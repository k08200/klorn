import Foundation

// One streamed chat turn on the Mac, the same protocol as the web's
// lib/chat-stream.ts: POST …/messages with `Accept: text/event-stream`, read
// the frames, and when the connection drops before `done`, reconnect to
// GET …/turn/events?after=<last seq> with the same back-off. A body that is
// not an event stream (steps closed on the server) is the whole JSON answer.

/// Why a turn ended without a reply in hand.
enum ChatTurnStreamError: Error, Sendable, Equatable {
    /// An `error` event: the turn failed on the server.
    case turn(code: String)
}

enum ChatTurnStreamRules {
    /// Back-off before each reconnect; its length is the number of attempts.
    static let reconnectDelaysMs: [Int] = [500, 1_000, 2_000]

    static func conversationPath(_ id: String) -> String {
        "/api/chat/conversations/\(encode(id))"
    }

    static func messagesPath(_ id: String) -> String { conversationPath(id) + "/messages" }
    static func replayPath(_ id: String, after seq: Int) -> String { conversationPath(id) + "/turn/events?after=\(seq)" }
    static func cancelPath(_ id: String) -> String { conversationPath(id) + "/turn/cancel" }

    /// A replay answer that means "nothing left": the turn ended and its
    /// replay window closed. The caller re-reads the thread.
    static func replayIsOver(status: Int) -> Bool { status == 204 || status == 404 }

    static func isEventStream(contentType: String?) -> Bool {
        (contentType ?? "").lowercased().contains("text/event-stream")
    }

    /// Path-segment encoding (ids are cuids today; this keeps a stray `/` or
    /// `?` from changing the route).
    static func encode(_ segment: String) -> String {
        var allowed = CharacterSet.alphanumerics
        allowed.insert(charactersIn: "-._~")
        return segment.addingPercentEncoding(withAllowedCharacters: allowed) ?? segment
    }
}

/// Reads one turn. Sendable and stateless between turns; the byte loop runs
/// off the main actor and hands each new frame to `onFrame`.
struct ChatTurnStreamer: Sendable {
    let api: APIClient

    /// Runs the turn to its end. Returns the reply, or nil when the stream
    /// was lost and could not be resumed (the caller re-reads the thread,
    /// where the persisted reply is). Throws the API's refusal of the POST,
    /// or `ChatTurnStreamError.turn` on an `error` event.
    func run(
        conversationId: String,
        body: Data,
        onFrame: @escaping @MainActor @Sendable (ChatTurnFrame) -> Void,
        onReconnect: @escaping @MainActor @Sendable (Int) -> Void
    ) async throws -> ChatDoneWire? {
        var lastSeq = 0
        let first = try await open(
            ChatTurnStreamRules.messagesPath(conversationId), method: "POST", body: body)
        guard (200...299).contains(first.status) else {
            throw await failure(status: first.status, bytes: first.bytes)
        }
        if !ChatTurnStreamRules.isEventStream(contentType: first.contentType) {
            let data = try await collect(first.bytes)
            do {
                return try JSONDecoder().decode(ChatDoneWire.self, from: data)
            } catch {
                throw APIError.decoding("chat turn")
            }
        }
        do {
            if let done = try await consume(first.bytes, lastSeq: &lastSeq, onFrame: onFrame) { return done }
        } catch let error as ChatTurnStreamError {
            throw error
        } catch is CancellationError {
            throw CancellationError()
        } catch {
            // A dropped connection: fall through to the reconnects.
        }

        for (index, delay) in ChatTurnStreamRules.reconnectDelaysMs.enumerated() {
            await onReconnect(index + 1)
            try await Task.sleep(nanoseconds: UInt64(delay) * 1_000_000)
            let replay: Opened
            do {
                replay = try await open(
                    ChatTurnStreamRules.replayPath(conversationId, after: lastSeq), method: "GET", body: nil)
            } catch {
                continue
            }
            if ChatTurnStreamRules.replayIsOver(status: replay.status) { return nil }
            guard (200...299).contains(replay.status) else { continue }
            do {
                if let done = try await consume(replay.bytes, lastSeq: &lastSeq, onFrame: onFrame) { return done }
            } catch let error as ChatTurnStreamError {
                throw error
            } catch is CancellationError {
                throw CancellationError()
            } catch {
                continue
            }
        }
        return nil
    }

    /// Asks the server to stop the turn. The stream then ends with a
    /// `done` whose `cancelled` is true.
    func cancel(conversationId: String) async throws {
        _ = try await api.data(ChatTurnStreamRules.cancelPath(conversationId), method: "POST")
    }

    // MARK: Transport

    private struct Opened: @unchecked Sendable {
        let status: Int
        let contentType: String?
        let bytes: URLSession.AsyncBytes
    }

    private func open(_ path: String, method: String, body: Data?) async throws -> Opened {
        guard let url = URL(string: api.base + path) else { throw APIError.transport("invalid URL") }
        var req = URLRequest(url: url)
        req.httpMethod = method
        req.timeoutInterval = 120
        req.setValue("text/event-stream", forHTTPHeaderField: "Accept")
        if let body {
            req.httpBody = body
            req.setValue("application/json", forHTTPHeaderField: "Content-Type")
        }
        if let token = api.token() {
            req.setValue("Bearer \(token)", forHTTPHeaderField: "Authorization")
        }
        let bytes: URLSession.AsyncBytes
        let response: URLResponse
        do {
            (bytes, response) = try await api.session.bytes(for: req)
        } catch {
            throw APIError.transport(error.localizedDescription, code: (error as? URLError)?.code.rawValue)
        }
        guard let http = response as? HTTPURLResponse else { throw APIError.transport("non-HTTP response") }
        return Opened(
            status: http.statusCode, contentType: http.value(forHTTPHeaderField: "Content-Type"), bytes: bytes)
    }

    private func collect(_ bytes: URLSession.AsyncBytes) async throws -> Data {
        var data = Data()
        for try await byte in bytes { data.append(byte) }
        return data
    }

    private func failure(status: Int, bytes: URLSession.AsyncBytes) async -> APIError {
        let data = (try? await collect(bytes)) ?? Data()
        switch status {
        case 401: return .unauthorized
        case 403: return APIClient.forbiddenError(data)
        default:
            struct Body: Decodable { let message: String?; let error: String? }
            let body = try? JSONDecoder().decode(Body.self, from: data)
            return .http(status, body?.message ?? body?.error)
        }
    }

    /// Reads frames until `done` (returned), an `error` event (thrown) or
    /// the end of the body (nil). Frames already seen (seq ≤ lastSeq) are
    /// skipped, so a replay never repeats a step.
    private func consume(
        _ bytes: URLSession.AsyncBytes,
        lastSeq: inout Int,
        onFrame: @escaping @MainActor @Sendable (ChatTurnFrame) -> Void
    ) async throws -> ChatDoneWire? {
        var parser = ChatSSEParser()
        var line: [UInt8] = []
        // Read bytes, not `.lines`: that sequence drops the blank line that
        // ends an SSE block.
        for try await byte in bytes {
            if byte != 0x0A {
                line.append(byte)
                continue
            }
            let text = String(decoding: line, as: UTF8.self)
            line.removeAll(keepingCapacity: true)
            guard let frame = parser.feed(line: text), frame.seq > lastSeq else { continue }
            lastSeq = frame.seq
            await onFrame(frame)
            switch frame.event {
            case .done(let done): return done
            case .error(let code): throw ChatTurnStreamError.turn(code: code)
            default: continue
            }
        }
        return nil
    }
}
