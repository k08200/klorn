import Foundation
import Observation

// Sidebar v2's data that no other screen reads: who is signed in (name,
// address, plan, from the /api/auth/me read the flags already make) and the
// user's organization (Klorn Teams). The organization is read ONLY from
// `GET /api/orgs/current` and `GET /api/orgs/current/members`, and only while
// the server opens Teams to this user (`user.teams`): neither route carries a
// member's mail, calendar or availability (packages/contract/src/orgs.ts).

/// The signed-in user as `GET /api/auth/me` describes them. Every field is
/// optional so an older server, or a field of the wrong type, still decodes.
struct MeProfile: Decodable, Equatable, Sendable {
    var name: String?
    var email: String?
    /// The user's own plan (FREE / PRO / …).
    var plan: String?
    /// The plan they actually get: their own, or a Klorn Teams seat's.
    var effectiveTier: String?

    init(name: String? = nil, email: String? = nil, plan: String? = nil, effectiveTier: String? = nil) {
        self.name = name
        self.email = email
        self.plan = plan
        self.effectiveTier = effectiveTier
    }

    init(from decoder: Decoder) throws {
        let c = try decoder.container(keyedBy: CodingKeys.self)
        func text(_ key: CodingKeys) -> String? { (try? c.decodeIfPresent(String.self, forKey: key)) ?? nil }
        name = text(.name)
        email = text(.email)
        plan = text(.plan)
        effectiveTier = text(.effectiveTier)
    }

    private enum CodingKeys: String, CodingKey { case name, email, plan, effectiveTier }
}

/// `GET /api/orgs/current`: `{ org: null }`, or the organization and the
/// user's membership. Only the fields the sidebar reads.
struct OrgViewWire: Decodable, Equatable, Sendable {
    struct Org: Decodable, Equatable, Sendable {
        let id: String
        let name: String
        let slug: String
        /// Purchased seats (0 while the team pays for none) and seats in use.
        let seatsPurchased: Int
        let seatsUsed: Int

        init(id: String, name: String, slug: String, seatsPurchased: Int = 0, seatsUsed: Int = 0) {
            self.id = id
            self.name = name
            self.slug = slug
            self.seatsPurchased = seatsPurchased
            self.seatsUsed = seatsUsed
        }

        init(from decoder: Decoder) throws {
            let c = try decoder.container(keyedBy: CodingKeys.self)
            id = try c.decode(String.self, forKey: .id)
            name = try c.decode(String.self, forKey: .name)
            slug = (try? c.decodeIfPresent(String.self, forKey: .slug)) ?? ""
            let seats = try? c.decodeIfPresent(Seats.self, forKey: .seats)
            seatsPurchased = seats?.purchased ?? 0
            seatsUsed = seats?.used ?? 0
        }

        private struct Seats: Decodable {
            let purchased: Int
            let used: Int
        }

        private enum CodingKeys: String, CodingKey { case id, name, slug, seats }
    }

    struct Me: Decodable, Equatable, Sendable {
        let membershipId: String
        /// "OWNER" | "MEMBER".
        let role: String

        var isOwner: Bool { role == "OWNER" }
    }

    let org: Org?
    let me: Me?
}

/// One row of `GET /api/orgs/current/members`: a name, an address, a role
/// and whether they share free/busy. Nothing else about the member.
struct OrgMemberWire: Decodable, Equatable, Sendable, Identifiable {
    let membershipId: String
    let name: String?
    let email: String
    /// "OWNER" | "MEMBER".
    let role: String
    let sharesFreeBusy: Bool
    let isYou: Bool

    var id: String { membershipId }
    var isOwner: Bool { role == "OWNER" }

    /// The name, else the address.
    var displayName: String {
        let trimmed = name?.trimmingCharacters(in: .whitespacesAndNewlines) ?? ""
        return trimmed.isEmpty ? email : trimmed
    }
}

struct OrgMembersWire: Decodable, Sendable {
    let members: [OrgMemberWire]
}

/// The organization for the sidebar's Team view and the profile line.
/// Owned by `ShellStore.org`; reset with the session.
@MainActor
@Observable
final class SidebarOrgStore {
    /// The organization and the user's membership; nil = none, Teams closed,
    /// unknown, or a failed read (the sidebar then shows Me only).
    struct OrgView: Equatable, Sendable {
        let org: OrgViewWire.Org
        let me: OrgViewWire.Me
    }

    private let api: APIClient
    private(set) var view: OrgView?
    private(set) var members: [OrgMemberWire]?
    private(set) var membersLoading = false
    private(set) var membersFailed = false

    /// A 401: the session is over (the model signs out).
    @ObservationIgnored var onUnauthorized: (() -> Void)?
    /// Bumped by `reset()`: an answer for an older session is dropped.
    @ObservationIgnored private var generation = 0

    init(api: APIClient) {
        self.api = api
    }

    /// Read the organization, then its members. Called while `user.teams` is
    /// on (`AppModel.applyClientFlags`); a 404 means Teams is closed to
    /// this user, which reads as "no organization".
    func refresh() async {
        let started = generation
        do {
            let answer = try await api.get("/api/orgs/current", as: OrgViewWire.self)
            guard started == generation else { return }
            if let org = answer.org, let me = answer.me {
                view = OrgView(org: org, me: me)
            } else {
                view = nil
                members = nil
            }
        } catch APIError.unauthorized {
            guard started == generation else { return }
            onUnauthorized?()
            return
        } catch {
            guard started == generation else { return }
            // No organization to show: never a stale one, never a guess.
            view = nil
            members = nil
            Log.app.debug("org read failed: \(String(describing: error), privacy: .private)")
            return
        }
        if view != nil { await refreshMembers() }
    }

    func refreshMembers() async {
        let started = generation
        membersLoading = members == nil
        defer { if started == generation { membersLoading = false } }
        do {
            let answer = try await api.get("/api/orgs/current/members", as: OrgMembersWire.self)
            guard started == generation else { return }
            members = answer.members
            membersFailed = false
        } catch APIError.unauthorized {
            guard started == generation else { return }
            onUnauthorized?()
        } catch {
            guard started == generation else { return }
            // The last list (if any) stays; the error line shows only without one.
            membersFailed = members == nil
            Log.app.debug("org members read failed: \(String(describing: error), privacy: .private)")
        }
    }

    /// Sign-out, another account, or Teams switched off.
    func reset() {
        generation &+= 1
        view = nil
        members = nil
        membersLoading = false
        membersFailed = false
    }

    /// Self-check / render seam: an organization without the network.
    func seedForCheck(view: OrgView?, members: [OrgMemberWire]?) {
        self.view = view
        self.members = members
        membersFailed = false
        membersLoading = false
    }
}
