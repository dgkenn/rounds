import SwiftUI
import Capacitor
import AuthenticationServices
import StoreKit
import UserNotifications
import Vision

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
        bridge?.registerPluginInstance(RoundsDevicePlugin())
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
    // One sign-in at a time. The controller is kept until Apple answers: ASAuthorizationController does not keep itself
    // alive, and answers from any other controller are ignored.
    private var pending: CAPPluginCall?
    private var controller: ASAuthorizationController?

    @objc func authorize(_ call: CAPPluginCall) {
        guard let nonce = call.getString("nonce"), !nonce.isEmpty, nonce.count <= 128 else {
            call.reject("The sign-in could not start.", "invalid")
            return
        }
        DispatchQueue.main.async {
            if self.pending != nil {
                call.reject("A sign-in is already open.", "busy")
                return
            }
            let request = ASAuthorizationAppleIDProvider().createRequest()
            request.requestedScopes = [.fullName, .email]
            request.nonce = nonce
            let controller = ASAuthorizationController(authorizationRequests: [request])
            controller.delegate = self
            controller.presentationContextProvider = self
            self.pending = call
            self.controller = controller
            controller.performRequests()
        }
    }

    public func presentationAnchor(for controller: ASAuthorizationController) -> ASPresentationAnchor {
        bridge?.viewController?.view.window ?? ASPresentationAnchor()
    }

    private func finish(_ controller: ASAuthorizationController) -> CAPPluginCall? {
        guard controller === self.controller, let call = pending else { return nil }
        pending = nil
        self.controller = nil
        return call
    }

    public func authorizationController(controller: ASAuthorizationController, didCompleteWithAuthorization authorization: ASAuthorization) {
        guard let call = finish(controller) else { return }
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
        guard let call = finish(controller) else { return }
        let canceled = (error as? ASAuthorizationError)?.code == .canceled
        call.reject(canceled ? "The sign-in was canceled." : "Sign in with Apple did not finish.", canceled ? "canceled" : "failed")
    }
}

// Phone features the website asks for (public/app.js): full brightness while a pickup code is on screen, the screen
// kept awake for a bartender or a showing code, the App Store rating prompt, QR reading with Vision, and clearing the
// app icon's badge. None of them touches money or orders.
@objc(RoundsDevicePlugin)
public class RoundsDevicePlugin: CAPPlugin, CAPBridgedPlugin {
    public let identifier = "RoundsDevicePlugin"
    public let jsName = "RoundsDevice"
    public let pluginMethods: [CAPPluginMethod] = [
        CAPPluginMethod(name: "brightness", returnType: CAPPluginReturnPromise),
        CAPPluginMethod(name: "keepAwake", returnType: CAPPluginReturnPromise),
        CAPPluginMethod(name: "requestReview", returnType: CAPPluginReturnPromise),
        CAPPluginMethod(name: "detectQR", returnType: CAPPluginReturnPromise),
        CAPPluginMethod(name: "clearBadge", returnType: CAPPluginReturnPromise)
    ]
    // The brightness the person had before a code went on screen. It is put back when the code goes away and while
    // the app is in the background, because iOS keeps an app's brightness after the app is left.
    private var wantBright = false
    private var savedBrightness: CGFloat?
    private let vision = DispatchQueue(label: "rounds.vision", qos: .userInitiated)

    override public func load() {
        let center = NotificationCenter.default
        center.addObserver(self, selector: #selector(restoreBrightness), name: UIApplication.willResignActiveNotification, object: nil)
        center.addObserver(self, selector: #selector(applyBrightness), name: UIApplication.didBecomeActiveNotification, object: nil)
    }

    private var screen: UIScreen? { bridge?.viewController?.view.window?.windowScene?.screen }
    private var scene: UIWindowScene? { bridge?.viewController?.view.window?.windowScene }

    @objc private func applyBrightness() {
        guard wantBright, let screen = screen else { return }
        if savedBrightness == nil { savedBrightness = screen.brightness }
        screen.brightness = 1.0
    }

    @objc private func restoreBrightness() {
        guard let saved = savedBrightness else { return }
        savedBrightness = nil
        screen?.brightness = saved
    }

    @objc func brightness(_ call: CAPPluginCall) {
        let on = call.getBool("on") ?? false
        DispatchQueue.main.async {
            self.wantBright = on
            if on { self.applyBrightness() } else { self.restoreBrightness() }
            call.resolve()
        }
    }

    @objc func keepAwake(_ call: CAPPluginCall) {
        let on = call.getBool("on") ?? false
        DispatchQueue.main.async {
            UIApplication.shared.isIdleTimerDisabled = on
            call.resolve()
        }
    }

    // iOS decides whether the prompt shows (at most three times a year), so this never reports whether it did.
    @objc func requestReview(_ call: CAPPluginCall) {
        DispatchQueue.main.async {
            if let scene = self.scene { AppStore.requestReview(in: scene) }
            call.resolve()
        }
    }

    // One camera frame as a base64 JPEG; answers the first QR code's text, or "" when there is none. A frame that
    // cannot be read is refused, and the website then reads QR codes itself (jsQR) for the rest of the scan.
    @objc func detectQR(_ call: CAPPluginCall) {
        guard let encoded = call.getString("image"), encoded.count <= 8_000_000,
              let data = Data(base64Encoded: encoded), let image = UIImage(data: data)?.cgImage else {
            call.reject("The camera frame could not be read.", "invalid")
            return
        }
        vision.async {
            let request = VNDetectBarcodesRequest()
            request.symbologies = [.qr]
            do {
                try VNImageRequestHandler(cgImage: image, options: [:]).perform([request])
                let value = request.results?.compactMap { $0.payloadStringValue }.first ?? ""
                call.resolve(["value": value])
            } catch {
                call.reject("Vision could not read the frame.", "failed")
            }
        }
    }

    @objc func clearBadge(_ call: CAPPluginCall) {
        UNUserNotificationCenter.current().setBadgeCount(0) { _ in call.resolve() }
    }
}
