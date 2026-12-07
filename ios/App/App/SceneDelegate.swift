import UIKit
import UserNotifications
import Capacitor
import WebKit

class SceneDelegate: UIResponder, UIWindowSceneDelegate {
    var window: UIWindow?

    func scene(_ scene: UIScene, willConnectTo session: UISceneSession, options connectionOptions: UIScene.ConnectionOptions) {
        guard let windowScene = scene as? UIWindowScene else { return }

        window = UIWindow(windowScene: windowScene)
        let controller = BIESBridgeViewController()
        window?.rootViewController = controller
        window?.makeKeyAndVisible()

        // On cold launch iOS delivers the tapped push in the scene connection options.
        // The plugin retains the action until the signed-in web app binds its listener.
        if let response = connectionOptions.notificationResponse,
           response.notification.request.trigger is UNPushNotificationTrigger,
           response.actionIdentifier == UNNotificationDefaultActionIdentifier {
            controller.loadViewIfNeeded()
            controller.bridge?.notificationRouter.pushNotificationHandler?.didReceive(response: response)
        }

        SceneDelegateProxy.shared.scene(scene, willConnectTo: session, options: connectionOptions)
    }

    func scene(_ scene: UIScene, openURLContexts URLContexts: Set<UIOpenURLContext>) {
        SceneDelegateProxy.shared.scene(scene, openURLContexts: URLContexts)
    }

    func scene(_ scene: UIScene, continue userActivity: NSUserActivity) {
        SceneDelegateProxy.shared.scene(scene, continue: userActivity)
    }
}

private final class BIESWebView: WKWebView {
    override var inputAccessoryView: UIView? {
        switch url?.path.trimmingCharacters(in: CharacterSet(charactersIn: "/")) {
        case "messages", "community", "dashboard/messages":
            return nil
        default:
            return super.inputAccessoryView
        }
    }
}

/// Registers the app's own plugins; Capacitor finds the npm ones by itself.
class BIESBridgeViewController: CAPBridgeViewController, UIGestureRecognizerDelegate {
    // WebKit uses inner scroll views for lists and chats. The outer scroll
    // view's interactive dismissal alone misses drags that start there.
    private lazy var keyboardDrag = UIPanGestureRecognizer(target: self, action: #selector(dragToKeyboard(_:)))
    private var keyboardEdge: CGFloat = 0

    func gestureRecognizerShouldBegin(_ gesture: UIGestureRecognizer) -> Bool {
        guard gesture === keyboardDrag else { return false }
        let edge = view.keyboardLayoutGuide.layoutFrame.minY
        let velocity = keyboardDrag.velocity(in: view)
        let y = keyboardDrag.location(in: view).y - keyboardDrag.translation(in: view).y
        guard edge < view.bounds.maxY - view.safeAreaInsets.bottom - 50,
              y >= edge - 128, y <= edge + 8, velocity.y > abs(velocity.x) else { return false }
        keyboardEdge = edge
        return true
    }

    func gestureRecognizer(_ gesture: UIGestureRecognizer, shouldRecognizeSimultaneouslyWith other: UIGestureRecognizer) -> Bool {
        gesture === keyboardDrag || other === keyboardDrag
    }

    @objc private func keyboardDidHide() {
        guard view.window?.windowScene?.activationState == .foregroundActive else { return }
        // UIKit can dismiss the keyboard while WebKit keeps its field focused,
        // leaving the bottom bar hidden and preventing a tap from reopening it.
        webView?.evaluateJavaScript("if (document.activeElement?.matches('input,textarea,[contenteditable=true]')) document.activeElement.blur()")
    }

    @objc private func dragToKeyboard(_ gesture: UIPanGestureRecognizer) {
        guard gesture.state == .changed || gesture.state == .ended,
              gesture.translation(in: view).y >= 44,
              gesture.location(in: view).y >= keyboardEdge - 8 else { return }
        view.endEditing(true)
    }

    override func webView(with frame: CGRect, configuration: WKWebViewConfiguration) -> WKWebView {
        BIESWebView(frame: frame, configuration: configuration)
    }

    override open func capacitorDidLoad() {
        bridge?.registerPluginInstance(SavedKeyPlugin())
        bridge?.registerPluginInstance(AppBadgePlugin())
        bridge?.registerPluginInstance(AppleSignInPlugin())
        bridge?.registerPluginInstance(MemberCallsPlugin())
        bridge?.registerPluginInstance(MemberFilesPlugin())
        bridge?.registerPluginInstance(ChatMediaStore())
        // iOS's rubber-band bounce at the top and bottom of a page, as in other
        // apps (Capacitor turns it off). Short pages bounce too. Nothing
        // reloads on a pull: the web view has no pull-to-refresh.
        NotificationCenter.default.addObserver(self, selector: #selector(keyboardDidHide), name: UIResponder.keyboardDidHideNotification, object: nil)
        keyboardDrag.delegate = self
        keyboardDrag.cancelsTouchesInView = false
        keyboardDrag.maximumNumberOfTouches = 1
        view.addGestureRecognizer(keyboardDrag)
        webView?.scrollView.keyboardDismissMode = .interactive
        webView?.scrollView.bounces = true
        webView?.scrollView.alwaysBounceVertical = true
    }
}
