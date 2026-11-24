import AVFAudio
import CallKit
import Capacitor
import PushKit
import UIKit

// PushKit can launch the app before Capacitor creates the bridge. Hold the system action
// until the signed-in client can look up the invitation and establish its audio session.
final class MemberCallSystem: NSObject, PKPushRegistryDelegate, CXProviderDelegate {
    static let shared = MemberCallSystem()
    static let changed = Notification.Name("BIESMemberCallChanged")
    private var registry: PKPushRegistry?
    private var provider: CXProvider?
    private let controller = CXCallController()
    private var ring: UUID?
    private var pendingAnswer: CXAnswerCallAction?
    private var action: (UUID, String)?
    private var token: String?
    private var deadline: DispatchWorkItem?

    func restore() {
        if UserDefaults.standard.bool(forKey: "memberVoipRegistration") { start() }
    }
    func start() {
        guard registry == nil else { return }
        UserDefaults.standard.set(true, forKey: "memberVoipRegistration")
        let config = CXProviderConfiguration()
        config.supportsVideo = false
        config.maximumCallsPerCallGroup = 1
        config.maximumCallGroups = 1
        config.supportedHandleTypes = [.generic]
        let provider = CXProvider(configuration: config)
        provider.setDelegate(self, queue: .main)
        self.provider = provider
        let registry = PKPushRegistry(queue: .main)
        registry.delegate = self
        self.registry = registry
        registry.desiredPushTypes = [.voIP]
    }
    func snapshot(consumeAction: Bool) -> [String:Any] {
        var result: [String:Any] = [:]
        if let token { result["token"] = token }
        if let ring { result["ring"] = ring.uuidString.lowercased() }
        if consumeAction, let (id, kind) = action {
            result["id"] = id.uuidString.lowercased()
            result["action"] = kind
            action = nil
        }
        return result
    }
    private func changed() { NotificationCenter.default.post(name: Self.changed, object: nil) }

    func pushRegistry(_ registry: PKPushRegistry, didUpdate credentials: PKPushCredentials, for type: PKPushType) {
        guard type == .voIP else { return }
        token = credentials.token.map { String(format: "%02x", $0) }.joined()
        changed()
    }
    func pushRegistry(_ registry: PKPushRegistry, didInvalidatePushTokenFor type: PKPushType) {
        token = nil
        changed()
    }
    func pushRegistry(_ registry: PKPushRegistry, didReceiveIncomingPushWith payload: PKPushPayload,
                      for type: PKPushType, completion: @escaping () -> Void) {
        let incoming = (payload.dictionaryPayload["callId"] as? String).flatMap(UUID.init(uuidString:))
        let id = incoming ?? UUID()
        let update = CXCallUpdate()
        update.remoteHandle = CXHandle(type: .generic, value: "BIES friend")
        update.hasVideo = false
        update.supportsHolding = false
        update.supportsGrouping = false
        update.supportsUngrouping = false
        update.supportsDTMF = false
        provider?.reportNewIncomingCall(with: id, update: update) { [weak self] error in
            DispatchQueue.main.async {
                defer { completion() }
                guard let self, error == nil else { return }
                guard incoming != nil, self.ring == nil || self.ring == id else {
                    self.provider?.reportCall(with: id, endedAt: Date(), reason: .failed)
                    return
                }
                self.ring = id
                self.deadline?.cancel()
                let timeout = DispatchWorkItem { [weak self] in self?.finish(id, reason: .unanswered) }
                self.deadline = timeout
                DispatchQueue.main.asyncAfter(deadline: .now() + 50, execute: timeout)
                self.changed()
            }
        }
    }
    func requestAnswer(_ id: UUID, completion: @escaping (Error?) -> Void) {
        controller.request(CXTransaction(action: CXAnswerCallAction(call: id)), completion: completion)
    }
    func provider(_ provider: CXProvider, perform answer: CXAnswerCallAction) {
        guard ring == answer.callUUID, pendingAnswer == nil else { answer.fail(); return }
        do {
            try AVAudioSession.sharedInstance().setCategory(.playAndRecord, mode: .voiceChat, options: [.allowBluetoothHFP])
        } catch { answer.fail(); finish(answer.callUUID, reason: .failed); return }
        pendingAnswer = answer
        action = (answer.callUUID, "answer")
        changed()
    }
    func answered(_ id: UUID) {
        guard ring == id else { return }
        deadline?.cancel()
        pendingAnswer?.fulfill()
        pendingAnswer = nil
    }
    func provider(_ provider: CXProvider, perform end: CXEndCallAction) {
        guard ring == end.callUUID else { end.fulfill(); return }
        action = (end.callUUID, "end")
        pendingAnswer?.fail()
        pendingAnswer = nil
        deadline?.cancel()
        ring = nil
        end.fulfill()
        changed()
    }
    func provider(_ provider: CXProvider, timedOutPerforming callAction: CXAction) {
        guard let timedOut = callAction as? CXCallAction, let id = ring, timedOut.callUUID == id else { return }
        action = (id, "end")
        finish(id, reason: .failed)
        changed()
    }
    func providerDidReset(_ provider: CXProvider) {
        if let id = ring { action = (id, "end") }
        pendingAnswer?.fail()
        pendingAnswer = nil
        deadline?.cancel()
        ring = nil
        changed()
    }
    func finish(_ id: UUID, reason: CXCallEndedReason = .remoteEnded) {
        guard ring == id else { return }
        pendingAnswer?.fail()
        pendingAnswer = nil
        deadline?.cancel()
        ring = nil
        provider?.reportCall(with: id, endedAt: Date(), reason: reason)
    }
}

@objc(MemberCallsPlugin)
public class MemberCallsPlugin: CAPPlugin, CAPBridgedPlugin {
    public let identifier = "MemberCallsPlugin"
    public let jsName = "MemberCalls"
    public let pluginMethods: [CAPPluginMethod] = ["start","snapshot","answer","answered","finish"].compactMap {
        CAPPluginMethod(name: $0, returnType: CAPPluginReturnPromise)
    }
    public override func load() {
        NotificationCenter.default.addObserver(self, selector: #selector(changed), name: MemberCallSystem.changed, object: nil)
    }
    @objc private func changed() { notifyListeners("changed", data: [:]) }
    @objc func start(_ call: CAPPluginCall) {
        DispatchQueue.main.async { MemberCallSystem.shared.start(); call.resolve() }
    }
    @objc func snapshot(_ call: CAPPluginCall) {
        DispatchQueue.main.async { call.resolve(MemberCallSystem.shared.snapshot(consumeAction: call.getBool("consumeAction") ?? false)) }
    }
    @objc func answer(_ call: CAPPluginCall) {
        guard let id = call.getString("id").flatMap(UUID.init(uuidString:)) else { call.reject("Call ID required"); return }
        DispatchQueue.main.async {
            MemberCallSystem.shared.requestAnswer(id) { error in
                if let error { call.reject(error.localizedDescription) } else { call.resolve() }
            }
        }
    }
    @objc func answered(_ call: CAPPluginCall) {
        DispatchQueue.main.async {
            if let id = call.getString("id").flatMap(UUID.init(uuidString:)) { MemberCallSystem.shared.answered(id) }
            call.resolve()
        }
    }
    @objc func finish(_ call: CAPPluginCall) {
        DispatchQueue.main.async {
            if let id = call.getString("id").flatMap(UUID.init(uuidString:)) { MemberCallSystem.shared.finish(id) }
            call.resolve()
        }
    }
}

