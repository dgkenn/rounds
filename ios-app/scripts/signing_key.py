#!/usr/bin/env python3
"""Keeps the private key behind the Apple Distribution certificate, encrypted, on the `signing` branch.

The App Store Connect API can create certificates, but each one needs a private key that CI must reuse
on every run (otherwise each build creates a new certificate and Apple's limit is hit quickly). GitHub
Actions can't write repository secrets, so the TestFlight job (.github/workflows/ios.yml) generates the key
once, encrypts it with the SIGNING_PASSPHRASE secret (PBKDF2-SHA256 + Fernet/AES), and stores it on a
separate branch. Same model as fastlane match. The key itself is never printed or committed in the clear.

usage:
  SIGNING_PASSPHRASE=… signing_key.py generate OUT_FILE     # new RSA-2048 key, encrypted
  SIGNING_PASSPHRASE=… signing_key.py decrypt IN_FILE OUT   # writes the PEM to OUT (mode 600)
"""
import base64
import os
import sys

from cryptography.fernet import Fernet, InvalidToken
from cryptography.hazmat.primitives import hashes, serialization
from cryptography.hazmat.primitives.asymmetric import rsa
from cryptography.hazmat.primitives.kdf.pbkdf2 import PBKDF2HMAC

ITERATIONS = 390_000
MAGIC = b"sigkey1"


def _fernet(salt: bytes) -> Fernet:
    passphrase = os.environ.get("SIGNING_PASSPHRASE", "")
    # The repository is public, so the encrypted key on the `signing` branch is too: the passphrase must be long.
    if len(passphrase) < 24:
        sys.exit("SIGNING_PASSPHRASE secret is missing or shorter than 24 characters: use a long random string")
    kdf = PBKDF2HMAC(algorithm=hashes.SHA256(), length=32, salt=salt, iterations=ITERATIONS)
    return Fernet(base64.urlsafe_b64encode(kdf.derive(passphrase.encode())))


def generate(out_path: str) -> None:
    key = rsa.generate_private_key(public_exponent=65537, key_size=2048)
    pem = key.private_bytes(
        serialization.Encoding.PEM,
        serialization.PrivateFormat.TraditionalOpenSSL,  # "BEGIN RSA PRIVATE KEY", what codemagic expects
        serialization.NoEncryption(),
    )
    salt = os.urandom(16)
    token = _fernet(salt).encrypt(pem)
    with open(out_path, "wb") as fh:
        fh.write(MAGIC + b":" + base64.b64encode(salt) + b":" + token)


def decrypt(in_path: str, out_path: str) -> None:
    with open(in_path, "rb") as fh:
        magic, salt_b64, token = fh.read().strip().split(b":", 2)
    if magic != MAGIC:
        sys.exit("not a signing key file")
    try:
        pem = _fernet(base64.b64decode(salt_b64)).decrypt(token)
    except InvalidToken:
        sys.exit("could not decrypt the signing key: SIGNING_PASSPHRASE doesn't match the one that made it")
    fd = os.open(out_path, os.O_WRONLY | os.O_CREAT | os.O_TRUNC, 0o600)
    with os.fdopen(fd, "wb") as fh:
        fh.write(pem)


if __name__ == "__main__":
    if sys.argv[1:2] == ["generate"] and len(sys.argv) == 3:
        generate(sys.argv[2])
    elif sys.argv[1:2] == ["decrypt"] and len(sys.argv) == 4:
        decrypt(sys.argv[2], sys.argv[3])
    else:
        sys.exit(__doc__)
