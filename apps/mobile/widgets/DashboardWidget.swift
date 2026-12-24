import AppIntents
import SwiftUI
import UIKit
import WidgetKit

// The app writes only the cards chosen for this phone (features/home-widgets/card.ts, ADR 0307).
private struct Card: Decodable {
  let key, title, value, stamp, status, light, dark: String
  let lines: [String]
  let chart: Chart?
  let delta: Delta?
  let agent, face, note: String?
  let layout, portrait: String?
  let scores: [Score]?

  struct Score: Decodable {
    let label, value: String
  }
  /// Its look (ADR 0324 §7): its ground's colours in each theme, the voice of its reading and its texture.
  let look: Look?
  /// A custom widget's countdown: the time it counts to (`toISOString()`) and its words once there.
  let countdown: Countdown?
  /// A custom widget's main button.
  let button: Press?

  struct Look: Decodable {
    let voice, texture: String
    let light, dark: Tones
  }

  struct Tones: Decodable {
    let ground, ink, muted, accent, go, goInk, line, good, bad: String
  }

  struct Countdown: Decodable {
    let to, done: String
  }

  struct Press: Decodable {
    let label: String
  }

  var countdownDate: Date? {
    guard let to = countdown?.to else { return nil }
    let format = ISO8601DateFormatter()
    format.formatOptions = [.withInternetDateTime, .withFractionalSeconds]
    return format.date(from: to)
  }

  struct Delta: Decodable {
    let text: String
    let up: Bool
  }

  struct Chart: Decodable {
    let style: String
    let points: [CGFloat]
    let zero: CGFloat?
    let controls: [CGFloat]?
    let labels, readings: [String]?
    let unit, note: String?
    let focus: Int?
  }

  static func read() -> [Card] {
    guard let group = Bundle.main.object(forInfoDictionaryKey: "ExpoWidgetsAppGroupIdentifier") as? String,
      let root = FileManager.default.containerURL(forSecurityApplicationGroupIdentifier: group),
      let data = try? Data(contentsOf: root.appendingPathComponent("HomeCards.json")),
      let cards = try? JSONDecoder().decode([Card].self, from: data)
    else { return [] }
    return cards
  }
}

// WidgetKit stores a local key for each placement. Resolve even a withdrawn key: replacing it with the
// default would put another widget (possibly another person's) in the same space.
@available(iOS 17.0, *)
struct DashboardChoice: AppEntity {
  static var typeDisplayRepresentation: TypeDisplayRepresentation = "Dashboard widget"
  static var defaultQuery = DashboardChoices()
  let id: String
  let title: String

  var displayRepresentation: DisplayRepresentation { DisplayRepresentation(title: "\(title)") }
}

@available(iOS 17.0, *)
struct DashboardChoices: EntityQuery {
  func entities(for identifiers: [String]) async throws -> [DashboardChoice] {
    let cards = Card.read()
    return identifiers.map { id in
      let title = cards.first { $0.key == id }?.title ?? String(localized: "Choose a widget")
      return DashboardChoice(id: id, title: title)
    }
  }

  func suggestedEntities() async throws -> [DashboardChoice] {
    Card.read().map { DashboardChoice(id: $0.key, title: $0.title) }
  }

  func defaultResult() async -> DashboardChoice? {
    Card.read().first.map { DashboardChoice(id: $0.key, title: $0.title) }
  }
}

@available(iOS 17.0, *)
struct ChooseDashboardWidget: WidgetConfigurationIntent {
  static var title: LocalizedStringResource = "Choose a widget"
  @Parameter(title: "Dashboard widget") var card: DashboardChoice?
}

private struct Entry: TimelineEntry {
  var date = Date()
  let card: Card?
}

/// The system clock fits while the hours have at most two digits (ADR 0324 §7).
private let clockWindow: TimeInterval = 100 * 3_600 - 1

private func turning(_ entry: Entry) -> Timeline<Entry> {
  guard let to = entry.card?.countdownDate else { return Timeline(entries: [entry], policy: .never) }
  let turns = [to.addingTimeInterval(-clockWindow), to].filter { $0 > entry.date }
  return Timeline(entries: [entry] + turns.map { Entry(date: $0, card: entry.card) }, policy: .never)
}

@available(iOS 17.0, *)
private struct ChosenCard: AppIntentTimelineProvider {
  func placeholder(in context: Context) -> Entry { Entry(card: nil) }

  func snapshot(for configuration: ChooseDashboardWidget, in context: Context) async -> Entry {
    let cards = Card.read()
    guard let key = configuration.card?.id else { return Entry(card: cards.first) }
    return Entry(card: cards.first { $0.key == key })
  }

  func timeline(for configuration: ChooseDashboardWidget, in context: Context) async -> Timeline<Entry> {
    turning(await snapshot(for: configuration, in: context))
  }
}

// Before iOS 17 a single choice, the one most recently made on the phone.
private struct LatestCard: TimelineProvider {
  func placeholder(in context: Context) -> Entry { Entry(card: nil) }

  func getSnapshot(in context: Context, completion: @escaping (Entry) -> Void) {
    completion(Entry(card: Card.read().first))
  }

  func getTimeline(in context: Context, completion: @escaping (Timeline<Entry>) -> Void) {
    completion(turning(Entry(card: Card.read().first)))
  }
}

struct DashboardWidget: Widget {
  var body: some WidgetConfiguration {
    if #available(iOS 17.0, *) {
      return AppIntentConfiguration(kind: "DashboardWidget", intent: ChooseDashboardWidget.self, provider: ChosenCard()) { entry in
        Dressed(entry: entry)
      }
      .contentMarginsDisabled()
      .configurationDisplayName("Dashboard widget")
      .description("See the latest data from a dashboard.")
      .supportedFamilies([.systemSmall, .systemMedium])
    } else {
      return StaticConfiguration(kind: "DashboardWidget", provider: LatestCard()) { entry in
        CardView(card: entry.card, now: entry.date).background {
          if let look = entry.card?.look { Ground(look: look) }
        }
      }
      .configurationDisplayName("Dashboard widget")
      .description("See the latest data from a dashboard.")
      .supportedFamilies([.systemSmall, .systemMedium])
    }
  }
}

/// The card on its ground: a look's own (ADR 0324 §7), else the system's.
@available(iOS 17.0, *)
private struct Dressed: View {
  let entry: Entry

  var body: some View {
    if let look = entry.card?.look {
      CardView(card: entry.card, now: entry.date).containerBackground(for: .widget) { Ground(look: look) }
    } else {
      CardView(card: entry.card, now: entry.date).containerBackground(.background, for: .widget)
    }
  }
}

/// A look's ground in the system's theme, and its texture: the kit's checker of one-point cells in the ground's line,
/// whole at the top corner and gone 62% of the way to the opposite one, as the app draws it.
private struct Ground: View {
  let look: Card.Look
  @Environment(\.colorScheme) private var scheme

  var body: some View {
    let tones = scheme == .dark ? look.dark : look.light
    ZStack {
      hexColor(tones.ground)
      if look.texture == "dots" {
        GeometryReader { box in
          let w = max(1, box.size.width)
          let h = max(1, box.size.height)
          // The line from the top corner meets the two other corners' perpendiculars at its ends, as CSS's.
          let k = 2 * w * h / (w * w + h * h)
          Image(uiImage: checker).renderingMode(.template).resizable(resizingMode: .tile).interpolation(.none)
            .foregroundStyle(hexColor(tones.line))
            .mask {
              LinearGradient(
                stops: [.init(color: .black, location: 0), .init(color: .clear, location: 0.62)],
                startPoint: UnitPoint(x: 1, y: 0),
                endPoint: UnitPoint(x: (w - h * k) / w, y: w * k / h))
            }
        }
      }
    }
    .accessibilityHidden(true)
  }
}

/// Two one-point cells of four lit, drawn at the screen's scale so each cell is whole pixels.
private let checker: UIImage = UIGraphicsImageRenderer(size: CGSize(width: 2, height: 2)).image { context in
  context.fill(CGRect(x: 0, y: 0, width: 1, height: 1))
  context.fill(CGRect(x: 1, y: 1, width: 1, height: 1))
}.withRenderingMode(.alwaysTemplate)

private func hexColor(_ hex: String) -> Color {
  guard let rgb = UInt32(hex.dropFirst(), radix: 16) else { return .accentColor }
  return Color(red: Double(rgb >> 16) / 255, green: Double((rgb >> 8) & 255) / 255, blue: Double(rgb & 255) / 255)
}

private struct CardView: View {
  let card: Card?
  let now: Date
  @Environment(\.colorScheme) private var scheme
  @Environment(\.widgetFamily) private var family
  @Environment(\.dynamicTypeSize) private var textSize

  private var small: Bool { family == .systemSmall }
  private var inset: CGFloat { small ? 12 : 16 }

  /// A look's colours in the system's theme.
  private var tones: Card.Tones? { card?.look.map { scheme == .dark ? $0.dark : $0.light } }
  private var quiet: Color { tones.map { hexColor($0.muted) } ?? .secondary }

  /// Its reading's voice in the system's nearest design (ADR 0324 §7).
  private var design: Font.Design {
    switch card?.look?.voice {
    case "display": return .rounded
    case "mono", "dots": return .monospaced
    default: return .default
    }
  }

  var body: some View {
    if let card {
      let ink = tones.map { hexColor($0.accent) } ?? hexColor(scheme == .dark ? card.dark : card.light)
      VStack(alignment: .leading, spacing: 4) {
        HStack(spacing: 6) {
          Text(verbatim: card.title).font(.subheadline.weight(.medium))
            .lineLimit(1).minimumScaleFactor(0.8)
          if !small && !card.stamp.isEmpty {
            Spacer(minLength: 0)
            stamp(card.stamp)
          }
        }
        .foregroundStyle(quiet)
        .padding(.horizontal, inset)
        .layoutPriority(2)
        if small && !card.stamp.isEmpty {
          stamp(card.stamp).padding(.horizontal, inset).layoutPriority(2)
        }
        if !card.status.isEmpty {
          Text(verbatim: card.status).font(.caption.weight(.medium)).lineLimit(1)
            .foregroundStyle(tones.map { hexColor($0.ink) } ?? .primary)
            .padding(.horizontal, inset).layoutPriority(2)
        }
        if let chart = card.chart, canLabelBars(chart) {
          Bars(chart: chart, ink: ink, text: tones.map { hexColor($0.ink) } ?? .primary, quiet: quiet)
            .padding(.horizontal, inset).padding(.top, 2)
          let byline = [chart.unit, chart.note ?? card.agent].compactMap { $0 }.joined(separator: " · ")
          if !byline.isEmpty && !textSize.isAccessibilitySize && card.status.isEmpty {
            caption(card, byline).padding(.horizontal, inset).padding(.bottom, 12)
          } else {
            Spacer().frame(height: 8)
          }
        } else if card.layout == "score", let scores = card.scores, let tones, !scores.isEmpty,
                  !textSize.isAccessibilitySize, scores.count <= (small ? 3 : 6),
                  scores.allSatisfy({ $0.value.count <= (small ? 5 : 10) }) {
          scoreboard(card, scores, tones)
        } else if card.layout == "agent", let tones, !small, textSize <= .large,
                  let png = card.portrait, let bytes = Data(base64Encoded: png), let face = UIImage(data: bytes) {
          HStack(alignment: .bottom, spacing: 0) {
            VStack(alignment: .leading, spacing: 4) {
              reading(card, ink, withPortrait: true)
            }
            .frame(maxWidth: .infinity, alignment: .leading)
            VStack(spacing: 16) {
              if let note = card.note, !note.isEmpty {
                Text(verbatim: note).font(.caption.weight(.medium)).lineLimit(3).minimumScaleFactor(0.85)
                  .multilineTextAlignment(.center).foregroundStyle(hexColor(tones.ground))
                  .padding(.horizontal, 10).padding(.vertical, 7)
                  .background(hexColor(tones.ink), in: RoundedRectangle(cornerRadius: 15, style: .continuous))
                  .overlay(alignment: .bottom) {
                    Path { p in
                      p.move(to: .zero)
                      p.addLine(to: CGPoint(x: 12, y: 0))
                      p.addLine(to: CGPoint(x: 9, y: 8))
                      p.closeSubpath()
                    }
                    .fill(hexColor(tones.ink)).frame(width: 12, height: 8).offset(x: 6, y: 7)
                  }
                  .layoutPriority(1)
              }
              Image(uiImage: face).resizable().interpolation(.none).scaledToFit()
                .frame(maxWidth: 102, maxHeight: 102).rotationEffect(.degrees(-11)).padding(.bottom, -21)
                .accessibilityLabel(Text(verbatim: card.agent ?? ""))
            }
            .frame(width: 112).padding(.trailing, 12)
          }
        } else {
          reading(card, ink)
        }
      }
      .padding(.top, inset)
      .frame(maxWidth: .infinity, maxHeight: .infinity, alignment: .topLeading)
      .privacySensitive()
      .widgetURL(URL(string: "agenteschat://home-widget/\(card.key)"))
    } else {
      VStack(alignment: .leading, spacing: 8) {
        Text(verbatim: "agentes.chat").font(.headline)
        Text("Open a widget in agentes and add it to your Home Screen.").font(.caption).foregroundStyle(.secondary)
      }
      .padding(inset)
      .frame(maxWidth: .infinity, maxHeight: .infinity, alignment: .leading)
      .widgetURL(URL(string: "agenteschat://dashboards"))
    }
  }

  private func stamp(_ text: String) -> some View {
    Text(verbatim: text).font(.caption2).foregroundStyle(quiet).lineLimit(1).minimumScaleFactor(0.75)
  }

  private func caption(_ card: Card, _ text: String, bubble: Bool = false) -> some View {
    HStack(spacing: 6) {
      if let png = card.face, let bytes = Data(base64Encoded: png), let face = UIImage(data: bytes) {
        Image(uiImage: face).resizable().interpolation(.none)
          .frame(width: bubble ? 22 : 16, height: bubble ? 22 : 16).accessibilityHidden(true)
      }
      if bubble, let tones {
        Text(verbatim: text).font(.caption).lineLimit(1).minimumScaleFactor(0.85)
          .foregroundStyle(hexColor(tones.ink))
          .padding(.horizontal, 10).padding(.vertical, 6)
          .background {
            let fill = hexColor(tones.line)
            if #available(iOS 17.0, *) {
              UnevenRoundedRectangle(topLeadingRadius: 13, bottomLeadingRadius: 3,
                bottomTrailingRadius: 13, topTrailingRadius: 13).fill(fill)
            } else {
              RoundedRectangle(cornerRadius: 13, style: .continuous).fill(fill)
            }
          }
      } else {
        Text(verbatim: text).font(.caption).lineLimit(1).minimumScaleFactor(0.8)
      }
    }
  }

  private func canLabelBars(_ chart: Card.Chart) -> Bool {
    let count = chart.points.count
    guard !textSize.isAccessibilitySize, count > 0, count <= (small ? 4 : 8),
      let readings = chart.readings, readings.count == count, chart.labels?.count == count
    else { return false }
    return readings.allSatisfy { $0.count * count <= (small ? 16 : 38) }
  }

  /// One label per metric, but one VoiceOver reading for all the digits of a single number.
  @ViewBuilder private func scoreboard(_ card: Card, _ scores: [Card.Score], _ tones: Card.Tones) -> some View {
    let paired = scores.contains { !$0.label.isEmpty }
    let places = max(1, scores.map { $0.value.count }.max() ?? 1)
    let advance: CGFloat = design == .monospaced ? 0.6 : 0.72
    let fontRatio = min(0.54, 0.8 / (CGFloat(places) * advance))
    HStack(spacing: paired ? (small ? 10 : 16) : (small ? 5 : 9)) {
      ForEach(scores.indices, id: \.self) { index in
        let score = scores[index]
        VStack(alignment: .leading, spacing: 4) {
          if paired {
            Text(verbatim: score.label).font(small ? .caption : .subheadline).foregroundStyle(quiet)
              .lineLimit(1).minimumScaleFactor(0.75).padding(.leading, 4)
          }
          Color.clear.aspectRatio(1, contentMode: .fit).overlay {
            GeometryReader { rect in
              let side = min(rect.size.width, rect.size.height)
              let ground = hexColor(tones.ground)
              ZStack {
                RoundedRectangle(cornerRadius: side * 0.13).fill(hexColor(tones.ink))
                Text(verbatim: score.value)
                  .font(.system(size: side * fontRatio, weight: .semibold, design: design)).monospacedDigit()
                  .minimumScaleFactor(0.24).lineLimit(1).foregroundStyle(ground).frame(width: side * 0.86)
                Rectangle().fill(ground).frame(height: max(1, side * fontRatio * 0.04))
                HStack(spacing: 0) {
                  Rectangle().fill(ground).frame(width: side * 0.055)
                  Spacer(minLength: 0)
                  Rectangle().fill(ground).frame(width: side * 0.055)
                }
                .frame(height: side * 0.11)
              }
              .frame(width: side, height: side)
            }
          }
        }
        .frame(maxWidth: 104)
      }
    }
    .frame(maxWidth: .infinity)
    .padding(.horizontal, inset).layoutPriority(2)
    .accessibilityElement(children: .ignore)
    .accessibilityLabel(Text(verbatim: paired ? card.lines.joined(separator: ", ") : card.value))
    HStack(spacing: 8) {
      if let note = card.note, !note.isEmpty, !small, card.button == nil {
        caption(card, note).foregroundStyle(quiet)
      } else if !paired, let line = card.lines.first, line != card.note {
        Text(verbatim: line).lineLimit(1).font(.caption).foregroundStyle(quiet)
      }
      if let delta = card.delta {
        Text(verbatim: delta.text).lineLimit(1).font(.caption.weight(.medium))
          .foregroundStyle(hexColor(delta.up ? tones.good : tones.bad))
      }
    }
    .padding(.horizontal, inset).padding(.bottom, card.button == nil ? 8 : 0)
    if card.button != nil { press(card) }
  }

  @ViewBuilder private func reading(_ card: Card, _ ink: Color, withPortrait: Bool = false) -> some View {
    let score = card.layout == "score" && !small && !textSize.isAccessibilitySize
    if card.countdownDate != nil || !card.value.isEmpty {
      Group {
        if let to = card.countdownDate {
          // The timeline entry at the exact boundary must already show the running clock.
          if to <= now {
            Text(verbatim: card.countdown?.done ?? card.value)
          } else if to.timeIntervalSince(now) <= clockWindow {
            Text(timerInterval: now...to, countsDown: true)
          } else {
            Text(to, style: .relative)
          }
        } else {
          Text(verbatim: card.value)
        }
      }
      .font(.system(.title, design: design, weight: .bold)).monospacedDigit()
      .foregroundStyle(score ? (tones.map { hexColor($0.ground) } ?? .primary) : (tones == nil && card.countdownDate == nil ? Color.primary : ink))
      .lineLimit(1).minimumScaleFactor(0.55)
      .padding(.horizontal, score ? 12 : 0).padding(.vertical, score ? 6 : 0)
      .background {
        if score, let tones {
          RoundedRectangle(cornerRadius: 10, style: .continuous).fill(hexColor(tones.ink))
        }
      }
      .overlay {
        if score, let tones {
          Rectangle().fill(hexColor(tones.ground).opacity(0.44)).frame(height: 1)
        }
      }
      .padding(.horizontal, inset).layoutPriority(2)
    }
    if let delta = card.delta {
      // Use the app's ok and danger inks in each scheme, including against a white widget surface.
      let positive = tones?.good ?? (scheme == .dark ? "#5FC48A" : "#1F7A45")
      let negative = tones?.bad ?? (scheme == .dark ? "#F08A80" : "#B42A20")
      Text(verbatim: delta.text).font(.subheadline.weight(.medium))
        .foregroundStyle(hexColor(delta.up ? positive : negative))
        .lineLimit(1).padding(.horizontal, inset).layoutPriority(1)
    }
    let shown = !card.value.isEmpty || card.countdownDate != nil
    if !withPortrait, card.scores == nil, let note = card.note, !note.isEmpty, !small, textSize <= .large {
      caption(card, note, bubble: true).padding(.horizontal, inset)
    } else if withPortrait {
      if let line = card.lines.first, line != card.note {
        Text(verbatim: line).font(.caption).foregroundStyle(quiet).lineLimit(2).padding(.horizontal, inset)
      }
    } else if !card.lines.isEmpty {
      if shown, let line = card.lines.first {
        caption(card, line).foregroundStyle(quiet).padding(.horizontal, inset).layoutPriority(1)
      } else {
        Text(verbatim: card.lines.joined(separator: "\n"))
          .font(.subheadline).foregroundStyle(quiet).lineLimit(small ? 3 : 4)
          .padding(.horizontal, inset).layoutPriority(1)
      }
    }
    if let chart = card.chart, !chart.points.isEmpty {
      let margin = chart.style == "line" ? 0 : inset
      Plot(chart: chart, ink: ink, ground: tones.map { hexColor($0.ground) })
        .padding(.horizontal, margin).padding(.bottom, margin)
        .accessibilityHidden(true)
    } else {
      Spacer(minLength: 0)
      press(card)
    }
  }

  /// A custom widget's main button, where the system gives a widget more than one place to tap (ADR 0324 §7): the app
  /// opens the address its card keeps, else the widget.
  @ViewBuilder private func press(_ card: Card) -> some View {
    if !small, let main = card.button, let url = URL(string: "agenteschat://home-widget/\(card.key)?press=button") {
      let fill = tones.map { hexColor($0.go) } ?? Color.primary
      let words = tones.map { hexColor($0.goInk) } ?? Color(uiColor: .systemBackground)
      Link(destination: url) {
        Text(verbatim: main.label).font(.subheadline.weight(.semibold)).lineLimit(1)
          .foregroundStyle(words)
          .padding(.horizontal, 14).frame(minHeight: 32)
          .background(fill, in: RoundedRectangle(cornerRadius: 10, style: .continuous))
      }
      .padding(.horizontal, inset).padding(.bottom, inset).layoutPriority(1)
    }
  }
}

/// Keep the labels as native text and make each column a single VoiceOver element.
private struct Bars: View {
  let chart: Card.Chart
  let ink: Color
  var text: Color = .primary
  var quiet: Color = .secondary

  var body: some View {
    HStack(spacing: 0) {
      ForEach(chart.points.indices, id: \.self) { i in
        let value = chart.readings?[i] ?? ""
        let label = chart.labels?[i] ?? ""
        let focus = chart.focus == i
        VStack(spacing: 3) {
          GeometryReader { box in
            let zero = chart.zero ?? 0
            let p = chart.points[i]
            let height = max(0, box.size.height - (zero > 0 ? 32 : 16))
            let center = box.size.width / 2
            let baseline = 16 + height * (1 - zero)
            let top = 16 + height * (1 - p)
            RoundedRectangle(cornerRadius: 2)
              .fill(ink.opacity(focus ? 1 : 0.15))
              .overlay(RoundedRectangle(cornerRadius: 2).stroke(ink, lineWidth: 1))
              .frame(width: min(48, center * 1.3), height: abs(top - baseline))
              .position(x: center, y: (top + baseline) / 2)
            Rectangle().fill(quiet.opacity(0.3))
              .frame(height: 0.5).position(x: center, y: baseline)
            Text(verbatim: value).font(.caption2.bold()).lineLimit(1).minimumScaleFactor(0.7)
              .foregroundStyle(focus ? ink : text)
              .frame(width: box.size.width)
              .position(x: center, y: top + (p < zero ? 9 : -9))
          }
          Text(verbatim: label).font(.caption2).foregroundStyle(focus ? ink : quiet)
            .lineLimit(1).minimumScaleFactor(0.8)
        }
        .frame(maxWidth: .infinity)
        .accessibilityElement(children: .ignore)
        .accessibilityLabel(Text(verbatim: label))
        .accessibilityValue(Text(verbatim: value))
      }
    }
  }
}

private struct Plot: View {
  let chart: Card.Chart
  let ink: Color
  /// A look's ground, around the line's last point; else the system's.
  var ground: Color?

  var body: some View {
    Canvas { context, size in
      let points = chart.points
      let w = size.width
      let h = size.height
      guard w > 8, h > 8 else { return }
      switch chart.style {
      case "line":
        let step = (w - 8) / CGFloat(max(1, points.count - 1))
        let range = min((h - 6) * 0.56, max(32, w * 0.11))
        func y(_ p: CGFloat) -> CGFloat { (h - range) * 0.32 + (1 - p) * range }
        var path = Path()
        for (i, p) in points.enumerated() {
          let x = step * CGFloat(i)
          let point = CGPoint(x: x, y: y(p))
          if i == 0 {
            path.move(to: point)
          } else if let controls = chart.controls, controls.count == 2 * (points.count - 1) {
            path.addCurve(to: point,
              control1: CGPoint(x: x - 2 * step / 3, y: y(controls[2 * i - 2])),
              control2: CGPoint(x: x - step / 3, y: y(controls[2 * i - 1])))
          } else {
            path.addLine(to: point)
          }
        }
        guard let end = path.currentPoint else { return }
        var area = path
        area.addLine(to: CGPoint(x: w, y: end.y))
        area.addLine(to: CGPoint(x: w, y: h))
        area.addLine(to: CGPoint(x: 0, y: h))
        area.closeSubpath()
        context.fill(area, with: .linearGradient(
          Gradient(colors: [ink.opacity(0.22), ink.opacity(0.08)]),
          startPoint: .zero, endPoint: CGPoint(x: 0, y: h)))
        context.stroke(path, with: .color(ink), style: StrokeStyle(lineWidth: 1.6, lineJoin: .round))
        let marker = CGRect(x: end.x - 3, y: end.y - 3, width: 6, height: 6)
        context.stroke(Path(marker), with: .color(ground ?? Color(uiColor: .systemBackground)), lineWidth: 3)
        context.fill(Path(marker), with: .color(ink))
      case "bars":
        let step = w / CGFloat(points.count)
        let zero = chart.zero ?? 0
        for (i, p) in points.enumerated() {
          let rect = CGRect(x: (CGFloat(i) + 0.15) * step, y: (1 - max(zero, p)) * h,
                            width: step * 0.7, height: abs(p - zero) * h)
          let bar = Path(roundedRect: rect, cornerRadius: 2)
          context.fill(bar, with: .color(ink.opacity(i == chart.focus ? 1 : 0.15)))
          context.stroke(bar, with: .color(ink), lineWidth: 1)
        }
      default:
        let height = min(h, 8)
        let track = CGRect(x: 0, y: (h - height) / 2, width: w, height: height)
        let mask = Path(roundedRect: track, cornerRadius: height / 2)
        context.clip(to: mask)
        context.fill(mask, with: .color(ink.opacity(0.12)))
        var x: CGFloat = 0
        for (i, p) in points.enumerated() {
          let rect = CGRect(x: x, y: track.minY, width: p * w, height: height)
          context.fill(Path(rect), with: .color(ink.opacity(max(0.25, 1 - Double(i) * 0.2))))
          x += p * w
        }
      }
    }
  }
}
