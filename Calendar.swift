import Foundation
import EventKit

// Only start times leave this process. EventKit expands recurring meetings.
struct Meeting {
    let start: Date
    let end: Date
    var allDay = false
    var canceled = false
    var declined = false
    var hasAnotherPerson = false
    var hasConference = false

    func matches(after now: Date, before limit: Date) -> Bool {
        start > now && start < limit && end > start && !allDay && !canceled &&
            !declined && (hasAnotherPerson || hasConference)
    }

    static func conference(_ text: String?) -> Bool {
        guard let text else { return false }
        let pattern = #"(?i)(?:https?://(?:[\w-]+\.)*(?:teams\.(?:microsoft\.com|live\.com|cloud\.microsoft)/(?:l/meetup-join|meet|meetup-join)/|meet\.google\.com/[a-z0-9-]+|zoom\.(?:us|com)/(?:j|s|my|w|wc)/|webex\.com/(?:meet|join|[\w-]+/j\.php)|facetime\.apple\.com/join|meet\.jit\.si/)|\b(?:Microsoft Teams (?:Meeting|Toplantısı)|Google Meet|Zoom Meeting)\b)"#
        return text.range(of: pattern, options: .regularExpression) != nil
    }
}

func nextMeeting(_ store: EKEventStore, now: Date) -> Date? {
    let limit = Calendar.current.date(byAdding: .day, value: 7, to: now) ?? now.addingTimeInterval(604800)
    let query = store.predicateForEvents(withStart: now, end: limit, calendars: nil)
    return store.events(matching: query).compactMap { event -> Date? in
        guard let start = event.startDate, let end = event.endDate,
              event.calendar?.type != .birthday, event.calendar?.type != .subscription else { return nil }
        let people = event.attendees ?? []
        let declined = people.contains { $0.isCurrentUser && $0.participantStatus == .declined }
        let invited = people.contains {
            !$0.isCurrentUser && $0.participantType != .resource && $0.participantType != .room &&
                $0.participantRole != .nonParticipant && $0.participantStatus != .declined
        } || (event.organizer?.isCurrentUser == false && people.contains { $0.isCurrentUser })
        let online = !invited && (Meeting.conference(event.url?.absoluteString) ||
                                  Meeting.conference(event.location) || Meeting.conference(event.notes))
        let meeting = Meeting(start: start, end: end, allDay: event.isAllDay,
                              canceled: event.status == .canceled, declined: declined,
                              hasAnotherPerson: invited, hasConference: online)
        return meeting.matches(after: now, before: limit) ? start : nil
    }.min()
}

enum ResultStatus: String { case ok, permission, denied, error }

func respond(_ status: ResultStatus, _ start: Date? = nil) {
    let ms = start.map { String(Int64(($0.timeIntervalSince1970 * 1000).rounded())) } ?? "null"
    print("{\"status\":\"\(status.rawValue)\",\"start\":\(ms)}")
}

@available(macOS 14, *)
func readCalendar(request: Bool) async {
    let status = EKEventStore.authorizationStatus(for: .event)
    switch status {
    case .restricted, .denied: return respond(.denied)
    case .notDetermined, .writeOnly:
        if !request { return respond(.permission) }
    case .fullAccess: break
    @unknown default: return respond(.error)
    }
    let store = EKEventStore()
    if status != .fullAccess {
        do {
            guard try await store.requestFullAccessToEvents() else { return respond(.denied) }
        } catch {
            let current = EKEventStore.authorizationStatus(for: .event)
            return respond(current == .denied || current == .restricted ? .denied : .error)
        }
    }
    respond(.ok, nextMeeting(store, now: Date()))
}

if #available(macOS 14, *) {
    await readCalendar(request: Array(CommandLine.arguments.dropFirst()) == ["--request"])
} else {
    respond(.error)
}
