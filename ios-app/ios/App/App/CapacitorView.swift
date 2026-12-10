import SwiftUI
import Capacitor
import AuthenticationServices

public struct CapacitorView: UIViewControllerRepresentable {
    public func makeUIViewController(context: Context) -> CAPBridgeViewController {
        RoundsBridgeViewController()
    }

    public func updateUIViewController(_ vc: CAPBridgeViewController, context: Context) {}
}

// The app's own plugins, registered with the bridge as it loads. The Rounds website calls them by name through
// window.Capacitor.nativePromise (public/app.js); in a browser they do not exist and the site uses its web flows.
class RoundsBridgeViewController: CAPBridgeViewController {
    override open func capacitorDidLoad() {
        bridge?.registerPluginInstance(RoundsApplePlugin())
    }
}

// Sign in with Apple with the system sheet (Face ID, Hide My Email). The website starts the sign-in and passes its
// nonce; this returns Apple's one-time code, which the Rounds server exchanges with Apple for the bundle ID
// (POST /auth/apple/native/finish). Apple gives the name only the first time an Apple ID signs in to the app.
@objc(RoundsApplePlugin)
public class RoundsApplePlugin: CAPPlugin, CAPBridgedPlugin, ASAuthorizationControllerDelegate, ASAuthorizationControllerPresentationContextProviding {
    public let identifier = "RoundsApplePlugin"
    public let jsName = "RoundsApple"
    public let pluginMethods: [CAPPluginMethod] = [
        CAPPluginMethod(name: "authorize", returnType: CAPPluginReturnPromise)
    ]
    private var pending: CAPPluginCall?

    @objc func authorize(_ call: CAPPluginCall) {
        guard let nonce = call.getString("nonce"), !nonce.isEmpty, nonce.count <= 128 else {
            call.reject("The sign-in could not start.", "invalid")
            return
        }
        DispatchQueue.main.async {
            self.pending?.reject("Another sign-in started.", "canceled")
            self.pending = call
            let request = ASAuthorizationAppleIDProvider().createRequest()
            request.requestedScopes = [.fullName, .email]
            request.nonce = nonce
            let controller = ASAuthorizationController(authorizationRequests: [request])
            controller.delegate = self
            controller.presentationContextProvider = self
            controller.performRequests()
        }
    }

    public func presentationAnchor(for controller: ASAuthorizationController) -> ASPresentationAnchor {
        bridge?.viewController?.view.window ?? ASPresentationAnchor()
    }

    public func authorizationController(controller: ASAuthorizationController, didCompleteWithAuthorization authorization: ASAuthorization) {
        guard let call = pending else { return }
        pending = nil
        guard let credential = authorization.credential as? ASAuthorizationAppleIDCredential,
              let codeData = credential.authorizationCode,
              let code = String(data: codeData, encoding: .utf8) else {
            call.reject("Apple returned no sign-in code.", "failed")
            return
        }
        call.resolve([
            "code": code,
            "givenName": credential.fullName?.givenName ?? "",
            "familyName": credential.fullName?.familyName ?? ""
        ])
    }

    public func authorizationController(controller: ASAuthorizationController, didCompleteWithError error: Error) {
        guard let call = pending else { return }
        pending = nil
        let canceled = (error as? ASAuthorizationError)?.code == .canceled
        call.reject(canceled ? "The sign-in was canceled." : "Sign in with Apple did not finish.", canceled ? "canceled" : "failed")
    }
}
