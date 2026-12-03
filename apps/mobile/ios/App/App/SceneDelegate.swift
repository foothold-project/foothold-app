import UIKit
import Capacitor
import WebKit

class SceneDelegate: UIResponder, UIWindowSceneDelegate {
    var window: UIWindow?

    func scene(_ scene: UIScene, willConnectTo session: UISceneSession, options connectionOptions: UIScene.ConnectionOptions) {
        guard let windowScene = scene as? UIWindowScene else { return }

        window = UIWindow(windowScene: windowScene)
        window?.rootViewController = MobileViewController()
        window?.makeKeyAndVisible()

        SceneDelegateProxy.shared.scene(scene, willConnectTo: session, options: connectionOptions)
    }

    func scene(_ scene: UIScene, openURLContexts URLContexts: Set<UIOpenURLContext>) {
        SceneDelegateProxy.shared.scene(scene, openURLContexts: URLContexts)
    }

    func scene(_ scene: UIScene, continue userActivity: NSUserActivity) {
        SceneDelegateProxy.shared.scene(scene, continue: userActivity)
    }
}

final class MobileViewController: CAPBridgeViewController, WKNavigationDelegate, WKUIDelegate {
    private let local = "capacitor://localhost"
    private var selected: String?
    private var firstLoad = true

    override func capacitorDidLoad() {
        super.capacitorDidLoad()
        webView?.configuration.userContentController.removeScriptMessageHandler(forName: "bridge")
        webView?.navigationDelegate = self
        webView?.uiDelegate = self
    }

    override var prefersStatusBarHidden: Bool { true }
    override var prefersHomeIndicatorAutoHidden: Bool { true }

    override func viewDidAppear(_ animated: Bool) {
        super.viewDidAppear(animated)
        UIApplication.shared.isIdleTimerDisabled = true
    }

    override func viewDidDisappear(_ animated: Bool) {
        UIApplication.shared.isIdleTimerDisabled = false
        super.viewDidDisappear(animated)
    }

    private func origin(_ url: URL?) -> String? {
        guard let url, let scheme = url.scheme?.lowercased(), let host = url.host?.lowercased(),
              url.user == nil, url.password == nil else { return nil }
        if scheme == "capacitor", host == "localhost", url.port == nil { return local }
        guard scheme == "https" else { return nil }
        let port = url.port.flatMap { $0 == 443 ? nil : ":\($0)" } ?? ""
        return "https://\(host)\(port)"
    }

    func webView(_ webView: WKWebView, decidePolicyFor action: WKNavigationAction,
                 decisionHandler: @escaping (WKNavigationActionPolicy) -> Void) {
        guard let destination = origin(action.request.url), let frame = action.targetFrame else {
            decisionHandler(.cancel)
            return
        }
        if destination == local {
            if frame.isMainFrame { selected = nil }
            decisionHandler(.allow)
            return
        }
        if frame.isMainFrame, action.sourceFrame.isMainFrame, selected == nil,
           origin(action.sourceFrame.request.url) == local {
            selected = destination
        }
        decisionHandler(destination == selected ? .allow : .cancel)
    }

    func webView(_ webView: WKWebView, decidePolicyFor response: WKNavigationResponse,
                 decisionHandler: @escaping (WKNavigationResponsePolicy) -> Void) {
        let destination = origin(response.response.url)
        let allowed = destination == local || (selected != nil && destination == selected)
        decisionHandler(allowed ? .allow : .cancel)
        if response.isForMainFrame, !allowed { showLauncher(webView, reason: "out") }
    }

    func webView(_ webView: WKWebView, didFailProvisionalNavigation navigation: WKNavigation!, withError error: Error) {
        let failure = error as NSError
        guard selected != nil, failure.code != NSURLErrorCancelled else { return }
        showLauncher(webView, reason: failure.code == NSURLErrorServerCertificateUntrusted ? "tls" : "net")
    }

    func webView(_ webView: WKWebView, didFinish navigation: WKNavigation!) {
        if firstLoad {
            firstLoad = false
            webView.isOpaque = true
        }
    }

    func webViewWebContentProcessDidTerminate(_ webView: WKWebView) {
        showLauncher(webView, reason: "net")
    }

    private func showLauncher(_ webView: WKWebView, reason: String) {
        selected = nil
        if let url = URL(string: "\(local)/?e=\(reason)") { webView.load(URLRequest(url: url)) }
    }

    func webView(_ webView: WKWebView, requestMediaCapturePermissionFor source: WKSecurityOrigin,
                 initiatedByFrame frame: WKFrameInfo, type: WKMediaCaptureType,
                 decisionHandler: @escaping (WKPermissionDecision) -> Void) {
        let port = source.port == 0 || source.port == 443 ? "" : ":\(source.port)"
        let requesting = "\(source.protocol)://\(source.host.lowercased())\(port)"
        let allowed = frame.isMainFrame && requesting == selected && origin(webView.url) == requesting
        decisionHandler(allowed ? .prompt : .deny)
    }
}
