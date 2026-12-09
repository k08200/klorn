import Foundation
import os

// The stubbed server and fixtures for the mail clean-up self-check
// (SelfCheckMailCleanup.swift). No network, no real mailbox.

/// Answers each "METHOD /path" with a canned reply and keeps every request,
/// body included, so a check can compare it with the web's. Each scenario
/// gets its own host: a request a finished scenario left running is
/// answered but never counted.
final class MailCleanupStubProtocol: URLProtocol, @unchecked Sendable {
    struct Call: Sendable, Equatable {
        let method: String
        let path: String
        let body: Data?
        let contentType: String?
    }

    struct Reply: Sendable {
        var status = 200
        var body = "{}"
    }

    private struct State {
        var host = ""
        var replies: [String: Reply] = [:]
        var calls: [Call] = []
    }

    private static let state = OSAllocatedUnfairLock(initialState: State())

    static func reset(host: String, _ replies: [String: Reply]) {
        state.withLock { $0 = State(host: host, replies: replies, calls: []) }
    }

    static func set(_ key: String, _ reply: Reply) { state.withLock { $0.replies[key] = reply } }
    static var calls: [Call] { state.withLock { $0.calls } }
    static func calls(_ key: String) -> [Call] { calls.filter { "\($0.method) \($0.path)" == key } }

    override class func canInit(with request: URLRequest) -> Bool { true }
    override class func canonicalRequest(for request: URLRequest) -> URLRequest { request }

    override func startLoading() {
        guard let url = request.url else { return }
        let method = request.httpMethod ?? "GET"
        let call = Call(
            method: method, path: url.path, body: Self.body(of: request),
            contentType: request.value(forHTTPHeaderField: "Content-Type"))
        let reply: Reply = Self.state.withLock { state in
            guard url.host == state.host else { return Reply(status: 404) }
            state.calls.append(call)
            return state.replies["\(method) \(url.path)"]
                ?? Reply(status: 404, body: #"{"message":"Route not found","error":"Not Found","statusCode":404}"#)  // wire-value
        }
        let response = HTTPURLResponse(
            url: url, statusCode: reply.status, httpVersion: "HTTP/1.1",
            headerFields: ["Content-Type": "application/json"])
        if let response { client?.urlProtocol(self, didReceive: response, cacheStoragePolicy: .notAllowed) }
        client?.urlProtocol(self, didLoad: Data(reply.body.utf8))
        client?.urlProtocolDidFinishLoading(self)
    }

    override func stopLoading() {}

    /// URLSession hands a protocol the body as a stream.
    private static func body(of request: URLRequest) -> Data? {
        if let body = request.httpBody { return body }
        guard let stream = request.httpBodyStream else { return nil }
        stream.open()
        defer { stream.close() }
        var data = Data()
        var buffer = [UInt8](repeating: 0, count: 4096)
        while stream.hasBytesAvailable {
            let read = stream.read(&buffer, maxLength: buffer.count)
            guard read > 0 else { break }
            data.append(buffer, count: read)
        }
        return data
    }
}

/// What an undo handler ran, read after the main actor got to it.
@MainActor
final class MailCleanupRunLog {
    var ran: [String] = []
}

@MainActor
enum MailCleanupScenarios {
    typealias Stub = MailCleanupStubProtocol

    static let execute = "POST /api/email/actions"
    static let dismiss = "POST /api/inbox/firewall/p1/dismiss"
    static let firewall = "GET /api/inbox/firewall"
    static let me = "GET /api/auth/me"
    static let undo = "POST /api/email/actions/b-1/undo"
    static let unsubscribePreview = "POST /api/email/senders/unsubscribe/preview"
    static let unsubscribe = "POST /api/email/senders/unsubscribe"
    static let blockPreview = "POST /api/email/senders/blocks/preview"
    static let blocks = "POST /api/email/senders/blocks"

    static let archived = #"{"success":true,"data":{"batchId":"b-1","status":"DONE","requested":1,"succeeded":1,"failed":[]}}"#
    static let nothingMoved = #"{"success":true,"data":{"batchId":"b-1","status":"FAILED","requested":1,"succeeded":0,"failed":[{"id":"e1","code":"NOT_CONNECTED"}]}}"#
    static let undone = #"{"success":true,"data":{"batchId":"b-1","restored":1,"failed":[],"late":0}}"#
    static let mailtoPreview = #"{"success":true,"data":{"emailId":"e1","sender":"news@list.example","displayName":"List","linkedInboxAccountId":null,"accountLabel":null,"method":"mailto","mailtoRecipient":"unsub@list.example","linkHost":null,"archivable":4,"archiveTooMany":false}}"#
    static let linkPreview = #"{"success":true,"data":{"emailId":"e1","sender":"news@list.example","displayName":null,"linkedInboxAccountId":"acc-2","accountLabel":"work@corp.example","method":"link","mailtoRecipient":null,"linkHost":"list.example","archivable":0,"archiveTooMany":false}}"#
    static let blockPreviewBoth = #"{"success":true,"data":{"sender":{"value":"news@list.example","count":12,"truncated":false,"blockId":null},"domain":{"value":"list.example","count":40,"truncated":false,"blockId":null}}}"#
    static let blockPreviewNoDomain = #"{"success":true,"data":{"sender":{"value":"me@gmail.com","count":3,"truncated":false,"blockId":null},"domain":null}}"#
    static let blockCreated = #"{"success":true,"data":{"block":{"id":"k1","scope":"SENDER","value":"news@list.example","mode":"SPAM"},"existing":{"status":"DONE","requested":12,"succeeded":12}}}"#

    static func unsubscribed(method: String, done: Bool, url: String?) -> String {
        let link = url.map { #","url":"\#($0)""# } ?? ""
        return #"{"success":true,"data":{"unsubscribe":{"method":"\#(method)","done":\#(done)\#(link)}}}"#
    }

    static func refusal(_ status: Int, _ code: String) -> Stub.Reply {
        Stub.Reply(status: status, body: #"{"success":false,"error":"refused","code":"\#(code)"}"#)
    }

    static func queue(source: String = "EMAIL") -> String {  // wire-value
        #"{"tiers":{"PUSH":[{"id":"p1","source":"\#(source)","sourceId":"e1","type":"email","title":"t","tier":"PUSH","priority":9,"surfacedAt":"2026-07-29T08:12:00Z","email":{"emailDbId":"e1","subject":"Invoice &amp; receipt","from":"news@list.example"},"hashStale":false}],"MEETING":[],"QUEUE":[],"INFO":[],"SILENT":[]},"summary":{"PUSH":1,"MEETING":0,"QUEUE":0,"INFO":0,"SILENT":0,"total":1}}"#
    }

    static func item(source: String = "EMAIL") -> FirewallItem? {  // wire-value
        (try? JSONDecoder().decode(FirewallResponse.self, from: Data(queue(source: source).utf8)))?
            .items(for: .push).first
    }

    static func detail(id: String = "e1", labels: [String]?, unsubscribe: String?) -> String {
        var fields = [#""id":"\#(id)""#, #""subject":"Invoice""#, #""from":"news@list.example""#]
        if let labels { fields.append(#""labels":[\#(labels.map { "\"\($0)\"" }.joined(separator: ","))]"#) }
        if let unsubscribe { fields.append(#""unsubscribe":"\#(unsubscribe)""#) }
        return "{" + fields.joined(separator: ",") + "}"
    }

    static func decodedDetail(id: String = "e1", labels: [String]?, unsubscribe: String?) -> EmailDetail? {
        try? JSONDecoder().decode(
            EmailDetail.self, from: Data(detail(id: id, labels: labels, unsubscribe: unsubscribe).utf8))
    }

    static let allOn = ClientFlags(mailCleanup: true, mailSpamActions: true, senderBlock: true, unsubscribeActions: true)
    static let noSpam = ClientFlags(mailCleanup: true, senderBlock: true, unsubscribeActions: true)

    private static var serial = 0
    static var opened: [URL] = []

    /// A signed-in model on the stub, its queue holding p1 (mail e1).
    static func model(
        _ replies: [String: Stub.Reply] = [:], flags: ClientFlags = allOn,
        source: String = "EMAIL", emailJSON: String = ""  // wire-value
    ) -> AppModel {
        serial += 1
        let host = "mail-cleanup-\(serial).stub.test"
        let defaults: [String: Stub.Reply] = [
            firewall: .init(body: queue(source: source)), me: .init(body: meJSON(flags)),
        ]
        Stub.reset(host: host, replies.merging(defaults) { mine, _ in mine })
        let configuration = URLSessionConfiguration.ephemeral
        configuration.protocolClasses = [Stub.self]
        let api = APIClient(base: "http://\(host)", session: URLSession(configuration: configuration), token: { "t" })
        let model = AppModel(tokenStore: InMemoryTokenStore(token: "t"), api: api)
        model.updateCheck = { .unknown }  // never GitHub from a harness
        model.seedForPreview(firewallJSON: queue(source: source), emailJSON: emailJSON, selectedItemId: "p1")
        model.applyClientFlags(flags)
        opened = []
        model.mailCleanup.openURL = { opened.append($0) }
        return model
    }

    /// `/me` as the server sends it, so a refresh keeps the scenario's flags.
    private static func meJSON(_ f: ClientFlags) -> String {
        #"{"user":{"mailCleanup":\#(f.mailCleanup),"mailSpamActions":\#(f.mailSpamActions),"senderBlock":\#(f.senderBlock),"unsubscribeActions":\#(f.unsubscribeActions),"chatMailActions":\#(f.chatMailActions)}}"#
    }

    static func json(_ data: Data?) -> NSDictionary? {
        data.flatMap { try? JSONSerialization.jsonObject(with: $0) as? NSDictionary }
    }

    static func json(_ text: String) -> NSDictionary? { json(Data(text.utf8)) }

    static func encoded(_ value: some Encodable) -> NSDictionary? { json(try? JSONEncoder().encode(value)) }

    /// The one body sent to `key`, compared as a JSON object with `expected`.
    static func sent(_ key: String, _ expected: String) -> Bool {
        let calls = Stub.calls(key)
        guard calls.count == 1, let body = json(calls[0].body), let want = json(expected) else { return false }
        return body.isEqual(want)
    }

    static func shown(_ model: AppModel) -> Bool {
        model.queue?.items(for: .push).contains { $0.id == "p1" } == true
    }

    static func settle() async {
        for _ in 0..<30 {
            try? await Task.sleep(for: .milliseconds(5))
            await Task.yield()
        }
    }
}
