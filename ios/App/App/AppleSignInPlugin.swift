import AuthenticationServices
import Capacitor
import CryptoKit

/**
 * Sign in with Apple. The app's side is src/services/appleSignIn.js; the
 * server's is server/src/services/appleSignIn.service.ts.
 *
 * signIn({ nonce }) shows Apple's sheet, asking for the member's name and
 * email. Apple gets the SHA-256 of the nonce (hex), as it expects: the
 * identity token carries that hash, and the server checks it against the raw
 * nonce the app sends it. Resolves { identityToken, authorizationCode,
 * givenName?, familyName? } (the name only the first time); rejects with the
 * code "cancelled" when the member closes the sheet, or "failed".
 *
 * Needs the Sign in with Apple capability: the entitlement in
 * App.entitlements, enabled for the App ID.
 */
@objc(AppleSignInPlugin)
public class AppleSignInPlugin: CAPPlugin, CAPBridgedPlugin, ASAuthorizationControllerDelegate,
    ASAuthorizationControllerPresentationContextProviding {
    public let identifier = "AppleSignInPlugin"
    public let jsName = "AppleSignIn"
    public let pluginMethods: [CAPPluginMethod] = [
        CAPPluginMethod(name: "signIn", returnType: CAPPluginReturnPromise),
    ]

    // The call in flight: the controller must outlive performRequests().
    private var pending: CAPPluginCall?
    private var controller: ASAuthorizationController?

    @objc func signIn(_ call: CAPPluginCall) {
        guard let nonce = call.getString("nonce"), nonce.count >= 16 else {
            call.reject("A nonce is required", "failed")
            return
        }
        DispatchQueue.main.async {
            // One sheet at a time: a call still waiting counts as closed.
            self.pending?.reject("Cancelled", "cancelled")
            let request = ASAuthorizationAppleIDProvider().createRequest()
            request.requestedScopes = [.fullName, .email]
            request.nonce = Self.sha256Hex(nonce)
            let controller = ASAuthorizationController(authorizationRequests: [request])
            controller.delegate = self
            controller.presentationContextProvider = self
            self.pending = call
            self.controller = controller
            controller.performRequests()
        }
    }

    static func sha256Hex(_ text: String) -> String {
        SHA256.hash(data: Data(text.utf8)).map { String(format: "%02x", $0) }.joined()
    }

    /// The call this controller answers, once; nil for one replaced since.
    private func take(_ controller: ASAuthorizationController) -> CAPPluginCall? {
        guard controller === self.controller, let call = pending else { return nil }
        pending = nil
        self.controller = nil
        return call
    }

    public func authorizationController(controller: ASAuthorizationController,
                                        didCompleteWithAuthorization authorization: ASAuthorization) {
        guard let call = take(controller) else { return }
        guard let credential = authorization.credential as? ASAuthorizationAppleIDCredential,
              let token = credential.identityToken.flatMap({ String(data: $0, encoding: .utf8) }),
              let code = credential.authorizationCode.flatMap({ String(data: $0, encoding: .utf8) }) else {
            call.reject("Sign in with Apple gave no token", "failed")
            return
        }
        var result: [String: Any] = ["identityToken": token, "authorizationCode": code]
        if let given = credential.fullName?.givenName, !given.isEmpty { result["givenName"] = given }
        if let family = credential.fullName?.familyName, !family.isEmpty { result["familyName"] = family }
        call.resolve(result)
    }

    public func authorizationController(controller: ASAuthorizationController, didCompleteWithError error: Error) {
        guard let call = take(controller) else { return }
        if (error as? ASAuthorizationError)?.code == .canceled {
            call.reject("Cancelled", "cancelled")
        } else {
            call.reject("Sign in with Apple failed", "failed", error)
        }
    }

    public func presentationAnchor(for controller: ASAuthorizationController) -> ASPresentationAnchor {
        return bridge?.webView?.window ?? ASPresentationAnchor()
    }
}
