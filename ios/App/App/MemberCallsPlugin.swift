import AVFAudio
import CallKit
import Capacitor
import PushKit
import UIKit

// PushKit can launch the app before Capacitor creates the bridge. Preserve the user's
// answer until the signed-in client can look up the invitation and join the call.
final class MemberCallSystem: NSObject, PKPushRegistryDelegate, CXProviderDelegate {
    static let shared = MemberCallSystem()
    static let changed = Notification.Name("BIESMemberCallChanged")
    private var registry: PKPushRegistry?
    private var provider: CXProvider?
    private let controller = CXCallController()
    private var ring: UUID?
    private var outgoing: UUID?
    private var muted = false
    private var muteRevision = 0
    private var answerAccepted = false
    private var audioActive = false
    private var audioActivation = 0
    private var audioWaiter: ((String?) -> Void)?
    private var audioTimeout: DispatchWorkItem?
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
        if let ring {
            result["ring"] = ring.uuidString.lowercased()
            result["muted"] = muted
            result["muteRevision"] = muteRevision
            if audioActive { result["audioActivation"] = audioActivation }
        }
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
        if (payload.dictionaryPayload["ended"] as? Bool) == true, let id = incoming {
            endFromPush(id, completion: completion)
            return
        }
        let id = incoming ?? UUID()
        let name = (payload.dictionaryPayload["callerName"] as? String) ?? "BIES member"
        reportIncoming(id, name: name, valid: incoming != nil) { _ in completion() }
    }

    // The caller hung up before this phone answered (server: notifyCallEnded).
    // iOS requires every VoIP push to report a call, so a ring that already
    // stopped is reported and ended at once.
    private func endFromPush(_ id: UUID, completion: @escaping () -> Void) {
        start()
        if ring == id {
            finish(id, reason: .remoteEnded)
            completion()
            return
        }
        provider?.reportNewIncomingCall(with: id, update: callUpdate("BIES member")) { [weak self] _ in
            DispatchQueue.main.async {
                self?.provider?.reportCall(with: id, endedAt: Date(), reason: .remoteEnded)
                completion()
            }
        }
    }

    private func callUpdate(_ name: String) -> CXCallUpdate {
        let update = CXCallUpdate()
        let trimmed = name.trimmingCharacters(in: .whitespacesAndNewlines)
        let display = trimmed.isEmpty ? "BIES member" : String(trimmed.prefix(100))
        update.localizedCallerName = display
        update.remoteHandle = CXHandle(type: .generic, value: display)
        update.hasVideo = false
        update.supportsHolding = false
        update.supportsGrouping = false
        update.supportsUngrouping = false
        update.supportsDTMF = false
        return update
    }

    private func reportIncoming(_ id: UUID, name: String, valid: Bool, completion: @escaping (Error?) -> Void) {
        start()
        provider?.reportNewIncomingCall(with: id, update: callUpdate(name)) { [weak self] error in
            DispatchQueue.main.async {
                defer { completion(error) }
                guard let self, error == nil else { return }
                guard valid, self.ring == nil || self.ring == id else {
                    self.provider?.reportCall(with: id, endedAt: Date(), reason: .failed)
                    return
                }
                self.muted = false
                self.ring = id
                self.deadline?.cancel()
                let timeout = DispatchWorkItem { [weak self] in self?.finish(id, reason: .unanswered) }
                self.deadline = timeout
                DispatchQueue.main.asyncAfter(deadline: .now() + 50, execute: timeout)
                self.changed()
            }
        }
    }
    func requestAnswer(_ id: UUID, name: String, completion: @escaping (Error?) -> Void) {
        let answer = { self.controller.request(CXTransaction(action: CXAnswerCallAction(call: id)), completion: completion) }
        if ring == id { answer(); return }
        // A foreground invitation can arrive over the app connection before its VoIP push.
        reportIncoming(id, name: name, valid: true) { error in
            if self.ring == id { answer() }
            else { completion(error ?? NSError(domain: "MemberCalls", code: 1)) }
        }
    }

    func startOutgoing(_ id: UUID, name: String, completion: @escaping (Error?) -> Void) {
        start()
        guard ring == nil else { completion(NSError(domain: "MemberCalls", code: 2)); return }
        let update = callUpdate(name)
        let action = CXStartCallAction(call: id, handle: update.remoteHandle!)
        outgoing = id
        ring = id
        muted = false
        controller.request(CXTransaction(action: action)) { error in
            DispatchQueue.main.async {
                if self.ring == id {
                    if error != nil { self.ring = nil; self.outgoing = nil }
                    else { self.provider?.reportCall(with: id, updated: update) }
                }
                completion(error)
            }
        }
    }

    func provider(_ provider: CXProvider, perform start: CXStartCallAction) {
        guard outgoing == start.callUUID, ring == outgoing else { start.fail(); return }
        do {
            try configureAudio()
            provider.reportOutgoingCall(with: start.callUUID, startedConnectingAt: Date())
            start.fulfill()
        } catch { start.fail(); action = (start.callUUID, "end"); finish(start.callUUID, reason: .failed); changed() }
    }

    func connected(_ id: UUID) {
        if outgoing == id && ring == id { provider?.reportOutgoingCall(with: id, connectedAt: Date()) }
    }

    private func configureAudio() throws {
        try AVAudioSession.sharedInstance().setCategory(.playAndRecord, mode: .voiceChat, options: [.allowBluetoothHFP])
    }

    func requestMute(_ id: UUID, muted: Bool, completion: @escaping (Error?) -> Void) {
        controller.request(CXTransaction(action: CXSetMutedCallAction(call: id, muted: muted)), completion: completion)
    }

    func provider(_ provider: CXProvider, perform mute: CXSetMutedCallAction) {
        guard ring == mute.callUUID else { mute.fail(); return }
        muteRevision += 1
        muted = mute.isMuted
        mute.fulfill()
        changed()
    }
    func provider(_ provider: CXProvider, perform answer: CXAnswerCallAction) {
        guard ring == answer.callUUID, !answerAccepted else { answer.fail(); return }
        do {
            try configureAudio()
        } catch { answer.fail(); finish(answer.callUUID, reason: .failed); return }
        // CallKit grants the audio session after the answer action is fulfilled.
        // The web client waits for didActivate before opening the microphone.
        answerAccepted = true
        action = (answer.callUUID, "answer")
        answer.fulfill()
        changed()
    }
    func answered(_ id: UUID) {
        guard ring == id else { return }
        deadline?.cancel()
    }

    func waitForAudio(_ id: UUID, completion: @escaping (String?) -> Void) {
        guard ring == id else { completion("Call ended."); return }
        if audioActive { completion(nil); return }
        guard audioWaiter == nil else { completion("Call audio is already starting."); return }
        audioWaiter = completion
        let timeout = DispatchWorkItem { [weak self] in
            guard let self, self.ring == id else { return }
            self.completeAudioWait("iPhone could not activate call audio. Please call again.")
        }
        audioTimeout = timeout
        DispatchQueue.main.asyncAfter(deadline: .now() + 12, execute: timeout)
    }

    private func completeAudioWait(_ error: String?) {
        audioTimeout?.cancel()
        audioTimeout = nil
        let completion = audioWaiter
        audioWaiter = nil
        completion?(error)
    }

    func provider(_ provider: CXProvider, didActivate audioSession: AVAudioSession) {
        guard ring != nil else { return }
        audioActive = true
        audioActivation += 1
        completeAudioWait(nil)
        changed()
    }

    func provider(_ provider: CXProvider, didDeactivate audioSession: AVAudioSession) {
        audioActive = false
    }
    func provider(_ provider: CXProvider, perform end: CXEndCallAction) {
        guard ring == end.callUUID else { end.fulfill(); return }
        action = (end.callUUID, "end")
        resetCall()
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
        guard let id = ring else { return }
        action = (id, "end")
        resetCall()
        changed()
    }
    func routes() -> [String:Any] {
        let session = AVAudioSession.sharedInstance()
        let inputs = session.availableInputs ?? []
        let output = session.currentRoute.outputs.first
        var choices = [["id":"speaker", "label":"Speaker", "kind":"speaker"]]
        if UIDevice.current.userInterfaceIdiom == .phone {
            choices.insert(["id":"receiver", "label":"iPhone", "kind":"receiver"], at: 0)
        }
        for input in inputs where input.portType != .builtInMic {
            let wireless = [.bluetoothHFP, .bluetoothLE].contains(input.portType)
            choices.append(["id":input.uid, "label":input.portName, "kind":wireless ? "bluetooth" : "headset"])
        }
        let selected: String
        switch output?.portType {
        case .builtInSpeaker: selected = "speaker"
        case .builtInReceiver: selected = "receiver"
        default: selected = session.currentRoute.inputs.first(where: { $0.portType != .builtInMic })?.uid ?? ""
        }
        return ["routes":choices, "selected":selected, "label":output?.portName ?? "Device audio"]
    }

    func selectRoute(_ route: String) throws {
        let session = AVAudioSession.sharedInstance()
        try configureAudio()
        let inputs = session.availableInputs ?? []
        let builtin = route == "speaker" || route == "receiver"
        let input = inputs.first { builtin ? $0.portType == .builtInMic : $0.uid == route }
        guard builtin || input != nil else { throw NSError(domain: "MemberCalls", code: 3) }
        try session.overrideOutputAudioPort(.none)
        try session.setPreferredInput(input)
        if route == "speaker" { try session.overrideOutputAudioPort(.speaker) }
    }

    private func resetCall() {
        completeAudioWait("Call ended.")
        answerAccepted = false
        audioActive = false
        audioActivation = 0
        deadline?.cancel()
        deadline = nil
        ring = nil
        outgoing = nil
        muted = false
        muteRevision = 0
        try? AVAudioSession.sharedInstance().overrideOutputAudioPort(.none)
        try? AVAudioSession.sharedInstance().setPreferredInput(nil)
    }

    func finish(_ id: UUID, reason: CXCallEndedReason = .remoteEnded) {
        guard ring == id else { return }
        resetCall()
        provider?.reportCall(with: id, endedAt: Date(), reason: reason)
    }
}

@objc(MemberCallsPlugin)
public class MemberCallsPlugin: CAPPlugin, CAPBridgedPlugin {
    public let identifier = "MemberCallsPlugin"
    public let jsName = "MemberCalls"
    public let pluginMethods: [CAPPluginMethod] = ["start","snapshot","answer","answered","finish","startOutgoing","connected","setMuted","getRoutes","selectRoute","waitForAudio"].compactMap {
        CAPPluginMethod(name: $0, returnType: CAPPluginReturnPromise)
    }
    public override func load() {
        NotificationCenter.default.addObserver(self, selector: #selector(routeChanged), name: AVAudioSession.routeChangeNotification, object: nil)
        NotificationCenter.default.addObserver(self, selector: #selector(changed), name: MemberCallSystem.changed, object: nil)
    }
    @objc private func routeChanged() { notifyListeners("routesChanged", data: [:]) }
    @objc func getRoutes(_ call: CAPPluginCall) {
        DispatchQueue.main.async { call.resolve(MemberCallSystem.shared.routes()) }
    }
    @objc func selectRoute(_ call: CAPPluginCall) {
        DispatchQueue.main.async {
            do { try MemberCallSystem.shared.selectRoute(call.getString("route") ?? ""); call.resolve() }
            catch { call.reject("This audio device is unavailable.") }
        }
    }
    @objc func waitForAudio(_ call: CAPPluginCall) {
        guard let id = call.getString("id").flatMap(UUID.init(uuidString:)) else { call.reject("Call ID required"); return }
        DispatchQueue.main.async {
            MemberCallSystem.shared.waitForAudio(id) { error in
                if let error { call.reject(error) } else { call.resolve() }
            }
        }
    }
    @objc func startOutgoing(_ call: CAPPluginCall) {
        guard let id = call.getString("id").flatMap(UUID.init(uuidString:)) else { call.reject("Call ID required"); return }
        DispatchQueue.main.async {
            MemberCallSystem.shared.startOutgoing(id, name: call.getString("name") ?? "BIES member") { error in
                if let error = error as NSError? {
                    let unavailable = error.domain == CXErrorDomainRequestTransaction &&
                        [CXErrorCodeRequestTransactionError.unentitled.rawValue, CXErrorCodeRequestTransactionError.unknownCallProvider.rawValue].contains(error.code)
                    call.reject(error.localizedDescription, unavailable ? "CALLKIT_UNAVAILABLE" : nil)
                } else { call.resolve() }
            }
        }
    }
    @objc func connected(_ call: CAPPluginCall) {
        DispatchQueue.main.async {
            if let id = call.getString("id").flatMap(UUID.init(uuidString:)) { MemberCallSystem.shared.connected(id) }
            call.resolve()
        }
    }
    @objc func setMuted(_ call: CAPPluginCall) {
        guard let id = call.getString("id").flatMap(UUID.init(uuidString:)) else { call.reject("Call ID required"); return }
        DispatchQueue.main.async {
            MemberCallSystem.shared.requestMute(id, muted: call.getBool("muted") ?? false) { error in
                if let error { call.reject(error.localizedDescription) } else { call.resolve() }
            }
        }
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
            MemberCallSystem.shared.requestAnswer(id, name: call.getString("name") ?? "BIES member") { error in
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

