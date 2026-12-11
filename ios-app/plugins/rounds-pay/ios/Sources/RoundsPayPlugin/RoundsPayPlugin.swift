import Foundation
import Capacitor
import PassKit
import SquareInAppPaymentsSDK

// Apple Pay in the Rounds app. Apple turns Apple Pay off in a web view that runs its own scripts, as the app's web view
// does, so the checkout page asks this plugin instead (public/app.js, nativeApplePay). It shows Apple's payment sheet for
// the round's exact total, and Square's In-App Payments SDK turns the authorized payment into a one-time Square token
// (a nonce). The page sends that token to the Rounds server like any other Square token; the server places the hold.
// Nothing here charges anyone, and no card number reaches Rounds.
//
// Which Apple merchant ID to use comes from Info.plist (RoundsApplePayMerchants: sandbox and/or production). The
// TestFlight job writes it only when the signing profile carries that merchant ID (.github/workflows/ios.yml), so a build
// without one reports ready: false and the page leaves Apple Pay greyed out.
@objc(RoundsPayPlugin)
public class RoundsPayPlugin: CAPPlugin, CAPBridgedPlugin, PKPaymentAuthorizationControllerDelegate {
    public let identifier = "RoundsPayPlugin"
    public let jsName = "RoundsPay"
    public let pluginMethods: [CAPPluginMethod] = [
        CAPPluginMethod(name: "status", returnType: CAPPluginReturnPromise),
        CAPPluginMethod(name: "pay", returnType: CAPPluginReturnPromise)
    ]

    // One payment sheet at a time. The controller is kept until Apple finishes with it; answers from any other are ignored.
    private var pending: CAPPluginCall?
    private var controller: PKPaymentAuthorizationController?
    private var nonce: String?
    private var problem: String?

    // Square's largest round is $5,000.00 (the server checks again).
    private let maxCents = 500_000

    // Square sandbox application IDs start with "sandbox-"; each Square environment has its own Apple merchant ID, because
    // one merchant ID holds one Square payment processing certificate.
    private func merchant(for applicationId: String) -> String? {
        guard let ids = Bundle.main.object(forInfoDictionaryKey: "RoundsApplePayMerchants") as? [String: String] else { return nil }
        guard let id = ids[applicationId.hasPrefix("sandbox-") ? "sandbox" : "production"], id.hasPrefix("merchant.") else { return nil }
        return id
    }

    private func validApplicationId(_ value: String?) -> String? {
        guard let value = value, value.range(of: "^[A-Za-z0-9_-]{8,100}$", options: .regularExpression) != nil else { return nil }
        return value
    }

    // ready: this build has a merchant ID for that Square environment and the phone can use Apple Pay at all.
    // hasCard: Wallet holds a card on a network Square accepts.
    @objc func status(_ call: CAPPluginCall) {
        guard let applicationId = validApplicationId(call.getString("applicationId")) else {
            call.resolve(["ready": false, "hasCard": false])
            return
        }
        guard let merchantId = merchant(for: applicationId) else {
            call.resolve(["ready": false, "hasCard": false])
            return
        }
        let networks = PKPaymentRequest.squarePaymentRequest(merchantIdentifier: merchantId, countryCode: "US", currencyCode: "USD").supportedNetworks
        call.resolve([
            "ready": PKPaymentAuthorizationController.canMakePayments(),
            "hasCard": PKPaymentAuthorizationController.canMakePayments(usingNetworks: networks)
        ])
    }

    // Shows the sheet for amountCents and resolves { nonce } once Square has made the token. Rejects with code
    // "cancelled" when the guest closes the sheet, "failed" when Square could not make a token, and "busy",
    // "invalid" or "unavailable" before any sheet opens.
    @objc func pay(_ call: CAPPluginCall) {
        guard let applicationId = validApplicationId(call.getString("applicationId")) else {
            call.reject("Apple Pay could not start.", "invalid")
            return
        }
        guard let merchantId = merchant(for: applicationId) else {
            call.reject("Apple Pay is not set up in this version of the app.", "unavailable")
            return
        }
        guard let cents = call.getInt("amountCents"), cents > 0, cents <= maxCents else {
            call.reject("Apple Pay could not start.", "invalid")
            return
        }
        let label = String((call.getString("label") ?? "Rounds").prefix(60))
        DispatchQueue.main.async {
            if self.pending != nil {
                call.reject("Apple Pay is already open.", "busy")
                return
            }
            SQIPInAppPaymentsSDK.squareApplicationID = applicationId
            let request = PKPaymentRequest.squarePaymentRequest(merchantIdentifier: merchantId, countryCode: "US", currencyCode: "USD")
            // Exact cents: never through a floating-point number.
            let amount = NSDecimalNumber(mantissa: UInt64(cents), exponent: -2, isNegative: false)
            request.paymentSummaryItems = [PKPaymentSummaryItem(label: label.isEmpty ? "Rounds" : label, amount: amount)]
            let controller = PKPaymentAuthorizationController(paymentRequest: request)
            controller.delegate = self
            self.pending = call
            self.controller = controller
            self.nonce = nil
            self.problem = nil
            controller.present { presented in
                DispatchQueue.main.async {
                    guard !presented, controller === self.controller, let call = self.pending else { return }
                    self.pending = nil
                    self.controller = nil
                    call.reject("Apple Pay could not open on this phone.", "unavailable")
                }
            }
        }
    }

    // The guest approved with Face ID: Square turns the payment into a token. The sheet shows done once the token exists;
    // whether the hold succeeds is shown by the app, as with Apple Pay on the website.
    public func paymentAuthorizationController(_ controller: PKPaymentAuthorizationController, didAuthorizePayment payment: PKPayment,
                                               handler completion: @escaping (PKPaymentAuthorizationResult) -> Void) {
        guard controller === self.controller else {
            completion(PKPaymentAuthorizationResult(status: .failure, errors: nil))
            return
        }
        SQIPApplePayNonceRequest(payment: payment).perform { cardDetails, error in
            DispatchQueue.main.async {
                if controller === self.controller, let nonce = cardDetails?.nonce, !nonce.isEmpty {
                    self.nonce = nonce
                    completion(PKPaymentAuthorizationResult(status: .success, errors: nil))
                } else {
                    self.problem = "Square could not take this Apple Pay payment. Nothing was charged."
                    completion(PKPaymentAuthorizationResult(status: .failure, errors: nil))
                }
            }
        }
    }

    // Called once the sheet is done, approved or not: answers the page exactly once.
    public func paymentAuthorizationControllerDidFinish(_ controller: PKPaymentAuthorizationController) {
        controller.dismiss {
            DispatchQueue.main.async {
                guard controller === self.controller, let call = self.pending else { return }
                let nonce = self.nonce
                let problem = self.problem
                self.pending = nil
                self.controller = nil
                self.nonce = nil
                self.problem = nil
                if let nonce = nonce {
                    call.resolve(["nonce": nonce])
                } else if let problem = problem {
                    call.reject(problem, "failed")
                } else {
                    call.reject("Apple Pay was closed. Nothing was charged.", "cancelled")
                }
            }
        }
    }
}
