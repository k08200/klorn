import Foundation
import SwiftUI

// Self-check for the redesigned Assistant on the Mac (chat-assistant.md
// E1–E3, CHAT_PANEL_V2), run by `KlornMac --self-check`: the SSE grammar,
// wire decoding, the reply's Markdown blocks and citations, the store's
// turn and card rules, its session hygiene, and source pins. No window and
// no network.

/// Every Assistant v2 check, as (name, passed).
@MainActor
func assistantV2SelfChecks(sourceDir: URL) async -> [(String, Bool)] {
    let (c1, c2, e1, ev1) = ("c1", "c2", "e1", "ev1")
    print("Assistant v2 (E1-E3: streamed steps, sources, history, action cards):")
    var results: [(String, Bool)] = []
    func check(_ name: String, _ passed: Bool) { results.append((name, passed)) }
    func decode<T: Decodable>(_ type: T.Type, _ json: String) -> T? {
        try? JSONDecoder().decode(T.self, from: Data(json.utf8))
    }

    // MARK: SSE grammar
    var parser = ChatSSEParser()
    let stream = [
        ": ping", "",
        "id: 1", "event: step.start", #"data: {"id":"a","kind":"search","label":"x","account":"me@example.com"}"#, "",
        "id: 2", "event: step.end", #"data: {"id":"a","count":4,"ms":120}"#, "",
        "id: 3", "event: nonsense", #"data: {"a":1}"#, "",
        "event: card", #"data: {"kind":"send","id":"p1"}"#, "",
        "id: 4", "event: sources", #"data: {"items":[{"ref":"S1","emailId":"e1","from":"a","subject":"s","date":"d","cited":true}]}"#, "",
        "id: 5", "event: card", "data: [1]", "",
        "id: 6\r", "event: done\r", #"data: {"reply":"ok [S1]","pendingActionIds":["p1"],"cancelled":false}"#, "",
    ].joined(separator: "\n")
    let frames = parser.feed(text: stream)
    check("the parser reads step, sources and done frames and skips pings",
          frames.map(\.seq) == [1, 2, 4, 6])
    if frames.count == 4 {
        check("step.start keeps kind and account",
              frames[0].event == .stepStart(ChatStepWire(id: "a", kind: "search", label: "x", account: "me@example.com")))
        check("step.end carries count and duration", frames[1].event == .stepEnd(id: "a", count: 4, ms: 120))
        if case .done(let done) = frames[3].event {
            check("done carries the reply and its cards", done.reply == "ok [S1]" && done.pendingActionIds == ["p1"])
        } else {
            check("done carries the reply and its cards", false)
        }
    } else {
        check("step.start keeps kind and account", false)
    }
    check("unknown events, frames without an id and non-object data are skipped",
          !frames.contains { if case .card = $0.event { return true } else { return false } })
    check("an error event reads its code",
          ChatSSEParser.parse(block: ["id: 9", "event: error", #"data: {"code":"TURN_FAILED"}"#])?.event
              == .error(code: "TURN_FAILED"))

    // MARK: Stream rules
    check("turn routes: messages, replay after a seq, cancel",
          ChatTurnStreamRules.messagesPath("c1") == "/api/chat/conversations/c1/messages"
              && ChatTurnStreamRules.replayPath("c1", after: 7) == "/api/chat/conversations/c1/turn/events?after=7"
              && ChatTurnStreamRules.cancelPath("c1") == "/api/chat/conversations/c1/turn/cancel"
              && ChatTurnStreamRules.encode("a/b?c") == "a%2Fb%3Fc")
    check("reconnect back-off is the web's 500, 1000, 2000 ms",
          ChatTurnStreamRules.reconnectDelaysMs == [500, 1_000, 2_000])
    check("204 and 404 end the replay; a JSON body is the old answer",
          ChatTurnStreamRules.replayIsOver(status: 204) && ChatTurnStreamRules.replayIsOver(status: 404)
              && !ChatTurnStreamRules.replayIsOver(status: 200)
              && ChatTurnStreamRules.isEventStream(contentType: "text/event-stream; charset=utf-8")
              && !ChatTurnStreamRules.isEventStream(contentType: "application/json"))

    // MARK: Wire
    let features = decode(ChatFeaturesWire.self, #"{"panelV2":true,"steps":true}"#)
    check("features decode; missing flags are off",
          features == ChatFeaturesWire(panelV2: true, steps: true, sources: false, draftEdit: false))
    let stored = decode(ChatStoredMessagesWire.self, #"""
    {"messages":[
      {"id":"m1","role":"user","content":"hi","metadata":null,"createdAt":"x"},
      {"id":"m2","role":"tool","content":"{}","metadata":null,"createdAt":"x"},
      {"id":"m3","role":"assistant","content":"see [S1]","createdAt":"x","metadata":{
        "steps":[{"id":"s","kind":"read","label":"Read"}],
        "sources":[{"ref":"S1","emailId":"e1","from":"a","subject":"s","date":"d","cited":true}],
        "pendingActionIds":["p1"],"cancelled":true,"turnErrorCode":"TURN_FAILED"}}
    ],"turnInFlight":false}
    """#)
    let turns = AssistantStoreRules.turns(stored?.messages ?? [])
    check("stored messages become bubbles; tool rows are not shown",
          turns.map(\.id) == ["m1", "m3"] && turns.last?.sources.first?.emailId == "e1"
              && turns.last?.pendingActionIds == ["p1"] && turns.last?.cancelled == true
              && turns.last?.errorCode == "TURN_FAILED" && turns.last?.steps.count == 1)
    let actions = decode(ChatPendingActionsWire.self, #"""
    {"actions":[
      {"id":"p1","status":"PENDING","toolName":"send_email","toolArgs":{"to":"a@b.co","subject":"s","body":"b","in_reply_to_email_id":"e1"}},
      {"id":"p2","status":"EXECUTED","toolName":"send_email","toolArgs":"{\"to\":\"c@d.co\"}","result":"ok"}
    ]}
    """#)?.actions ?? []
    check("send cards decode object and string tool args",
          actions.count == 2 && actions[0].args.inReplyToEmailId == "e1" && actions[1].args.to == "c@d.co")
    check("card phases follow the row's status",
          actions.map(AssistantStoreRules.phase) == [.pending, .done]
              && AssistantStoreRules.phase(ChatPendingActionWire(
                  id: "x", status: "EXECUTED", toolName: "send_email", args: ChatSendArgsWire())) == .running
              && AssistantStoreRules.phase(ChatPendingActionWire(
                  id: "x", status: "REJECTED", toolName: "send_email", args: ChatSendArgsWire())) == .rejected)
    let failed = decode(ChatPendingActionsWire.self, #"""
    {"actions":[
      {"id":"u","status":"FAILED","toolName":"send_email","toolArgs":{},"result":"x","outcome":"UNKNOWN"},
      {"id":"f","status":"FAILED","toolName":"send_email","toolArgs":{},"result":"x"}
    ]}
    """#)?.actions ?? []
    check("a send nobody can confirm says check Sent, never \"couldn't send\"",
          failed.map(AssistantStoreRules.phase) == [.unknown, .failed]
              && ChatSendCardRules.phaseLabel(.unknown) != ChatSendCardRules.phaseLabel(.failed))
    let original = ChatSendArgsWire(to: "a@b.co", subject: "s", body: "b")
    let patch = AssistantStoreRules.patch(
        original: original, edited: ChatSendArgsWire(to: "a@b.co", subject: "s", body: "b2"))
    let patchJSON = (try? JSONEncoder().encode(patch)).map { String(decoding: $0, as: UTF8.self) } ?? ""
    check("an edited draft sends only what changed", patchJSON == #"{"body":"b2"}"#
          && AssistantStoreRules.patch(original: original, edited: original).isEmpty)
    let request = ChatTurnRequestV2(
        text: "q", context: AssistantStoreRules.requestContext(.email(id: e1, title: "t")))
    let requestJSON = (try? JSONEncoder().encode(request)).map { String(decoding: $0, as: UTF8.self) } ?? ""
    let bare = (try? JSONEncoder().encode(ChatTurnRequestV2(text: "q", context: nil)))
        .map { String(decoding: $0, as: UTF8.self) } ?? ""
    check("the turn sends the chip as context and nothing else",
          requestJSON.contains(#""emailId":"e1""#) && !requestJSON.contains("eventId")
              && !requestJSON.contains("cards") && bare == #"{"text":"q"}"#)

    // MARK: Turn events
    var live = AssistantTurnV2(id: "r", role: .assistant, text: "", streaming: true)
    AssistantStoreRules.apply(.stepStart(ChatStepWire(id: "a", kind: "search")), to: &live)
    AssistantStoreRules.apply(.stepEnd(id: "a", count: 3, ms: 50), to: &live)
    AssistantStoreRules.apply(.card(kind: "send", id: "p1"), to: &live)
    AssistantStoreRules.apply(.card(kind: "send", id: "p1"), to: &live)
    check("steps update in place and a card is added once",
          live.steps.count == 1 && live.steps[0].count == 3 && live.steps[0].ms == 50 && live.pendingActionIds == ["p1"]
              && live.streaming)
    AssistantStoreRules.apply(.done(ChatDoneWire(reply: "done", cancelled: true)), to: &live)
    check("done ends the turn with its reply and keeps the live steps",
          !live.streaming && live.text == "done" && live.cancelled && live.steps.count == 1)

    // MARK: Titles, send
    let long = String(repeating: "a", count: 70)
    check("a chat's title is its first 60 characters, on one line",
          AssistantStoreRules.autoTitle(long).count == 60 && AssistantStoreRules.autoTitle("a\nb") == "a b")
    check("empty or busy composer does not send",
          !AssistantStoreRules.canSend("  \n", busy: false) && !AssistantStoreRules.canSend("q", busy: true)
              && AssistantStoreRules.canSend("q", busy: false))
    check("panel width stays between 320 and 520",
          AssistantStoreRules.clampWidth(100) == 320 && AssistantStoreRules.clampWidth(900) == 520)
    check("step lines are worded by kind",
          ["search", "read", "read_thread", "calendar", "draft", "cleanup", "other"].allSatisfy {
              let key = "assistant.v2.step." + $0
              return L10n.keys(forLanguage: "en").contains(key)
          })

    // MARK: Markdown
    let blocks = ChatMarkdownRules.blocks(
        "## plan\n\nfirst line\nsecond line\n\n3. three\n4. four\n\n- a\n  - b\n\n> quoted\n\n```swift\nlet x = 1\n```\n\n| a | b |\n|---|:-:|\n| 1 | 2 |\n\n---")
    check("blocks: heading, paragraph, lists, quote, code, table, rule",
          blocks == [
              .heading(level: 2, text: "plan"),
              .paragraph("first line\nsecond line"),
              .list(ordered: true, start: 3, items: ["three", "four"]),
              .list(ordered: false, start: 1, items: ["a", "  b"]),
              .quote("quoted"),
              .code(language: "swift", text: "let x = 1"),
              .table(header: ["a", "b"], rows: [["1", "2"]]),
              .rule,
          ])
    check("citations become numbered links; a real link label is left alone",
          ChatMarkdownRules.linkingCitations("see [S1] and [S12](x)")
              == "see [1](klorn-cite://S1) and [S12](x)")
    check("a citation link names its source",
          URL(string: "klorn-cite://S3").flatMap(ChatMarkdownRules.citationRef) == "S3")
    let unsafe = ChatMarkdownRules.inline("[x](javascript:alert(1)) and [y](https://klorn.app)")
    let links = unsafe.runs.compactMap { $0.link }
    check("only http, https and mailto links stay links",
          links.map(\.absoluteString) == ["https://klorn.app"]
              && !ChatMarkdownRules.isSafeLink(URL(string: "file:///etc/passwd")!))
    check("copy text keeps the words, not the Markdown",
          ChatMarkdownRules.plainText("**bold** [S1]") == "bold 1")
    check("source numbers read from their ref", ChatSourceRules.number("S12") == "12")

    // MARK: Store
    let store = AssistantStore(api: APIClient())
    store.seedForRender(
        features: ChatFeaturesWire(panelV2: true, steps: true, sources: true, draftEdit: true),
        conversationId: "c1", turns: turns, actions: actions,
        history: [
            ChatConversationSummaryWire(id: c1, title: "a", pinned: false),
            ChatConversationSummaryWire(id: c2, title: "b", pinned: true),
        ])
    check("history: pinned first, then recent",
          store.historySections.pinned.map(\.id) == ["c2"] && store.historySections.recent.map(\.id) == ["c1"])
    store.context = .event(id: ev1, title: "standup")
    store.syncContext(openedEmail: nil)
    check("an event chip survives the mail closing", store.context == .event(id: ev1, title: "standup"))
    store.commandNewChat()
    check("new chat clears the thread and its cards",
          store.conversationId == nil && store.turns.isEmpty && store.actions.isEmpty && store.context == nil)
    store.reset()
    check("sign-out leaves nothing of the last account", store.isClean && !store.isOn)
    let calendarDraftModel = AssistantStore.describe(APIError.entitlementRequired)
    check("a plan refusal reads as the plan, not a failure", calendarDraftModel == L("assistant.v2.error.plan"))

    // MARK: Sources
    let files = swiftSources(under: sourceDir)
    func text(_ name: String) -> String {
        files.first { $0.lastPathComponent == name }.flatMap { try? String(contentsOf: $0, encoding: .utf8) } ?? ""
    }
    let panel = text("AssistantPanel.swift")
    check("flag off keeps today's panel; flag on mounts the v2 panel",
          panel.contains("if model.assistantV2.isOn") && panel.contains("AssistantPanelV2(store: model.assistantV2)")
              && panel.contains("AssistantThread(showsStarters: false)"))
    let panelV2 = text("AssistantPanelV2.swift")
    check("the panel's keys are the shell menu's: actions published, no ⇧⌘O of its own",
          panelV2.contains(".assistantMenuActions(menuActions") && !panelV2.contains(".keyboardShortcut(\"o\""))
    check("quick ask's hand-over opens the same chat in the v2 panel",
          text("AppModel.swift").contains("if assistantV2.isOn { Task { await assistantV2.adopt(conversationId: id) } }"))
    let storeSource = text("AssistantStore.swift")
    check("a send card sends only through the approve route, on a pending card",
          storeSource.contains(#"\(approve ? "approve" : "reject")"#)
              && storeSource.contains("AssistantStoreRules.phase(action) == .pending"))
    check("an unconfirmed send shows the check-Sent sentence, and a 502 reloads the card",
          text("ChatActionCardV2.swift").contains(#"L("proposals.sendUnknown")"#)
              && storeSource.contains("if case APIError.http(502, _) = error"))
    check("the stream reads bytes, not lines (lines drops the blank line that ends a frame)",
          !text("ChatTurnStream.swift").contains("bytes.lines"))
    check("the calendar's Ask opens the panel with the event",
          text("CalendarV2Screen.swift").contains("model.assistantV2.askAbout(event: event, model: model)"))
    results += localizedKeyChecks(prefix: "assistant.v2.", files: files, label: "assistant v2")
    return results
}
