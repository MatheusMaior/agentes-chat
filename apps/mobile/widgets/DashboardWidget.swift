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
  let agent, face: String?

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
  let date = Date()
  let card: Card?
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
    let entry = await snapshot(for: configuration, in: context)
    return Timeline(entries: [entry], policy: .never)
  }
}

// Before iOS 17 a single choice, the one most recently made on the phone.
private struct LatestCard: TimelineProvider {
  func placeholder(in context: Context) -> Entry { Entry(card: nil) }

  func getSnapshot(in context: Context, completion: @escaping (Entry) -> Void) {
    completion(Entry(card: Card.read().first))
  }

  func getTimeline(in context: Context, completion: @escaping (Timeline<Entry>) -> Void) {
    completion(Timeline(entries: [Entry(card: Card.read().first)], policy: .never))
  }
}

struct DashboardWidget: Widget {
  var body: some WidgetConfiguration {
    if #available(iOS 17.0, *) {
      return AppIntentConfiguration(kind: "DashboardWidget", intent: ChooseDashboardWidget.self, provider: ChosenCard()) { entry in
        CardView(card: entry.card).containerBackground(.background, for: .widget)
      }
      .contentMarginsDisabled()
      .configurationDisplayName("Dashboard widget")
      .description("See the latest data from a dashboard.")
      .supportedFamilies([.systemSmall, .systemMedium])
    } else {
      return StaticConfiguration(kind: "DashboardWidget", provider: LatestCard()) { entry in
        CardView(card: entry.card)
      }
      .configurationDisplayName("Dashboard widget")
      .description("See the latest data from a dashboard.")
      .supportedFamilies([.systemSmall, .systemMedium])
    }
  }
}

private struct CardView: View {
  let card: Card?
  @Environment(\.colorScheme) private var scheme
  @Environment(\.widgetFamily) private var family
  @Environment(\.dynamicTypeSize) private var textSize

  private var small: Bool { family == .systemSmall }
  private var inset: CGFloat { small ? 12 : 16 }

  var body: some View {
    if let card {
      let ink = accent(scheme == .dark ? card.dark : card.light)
      VStack(alignment: .leading, spacing: 4) {
        HStack(spacing: 6) {
          Text(verbatim: card.title).font(.subheadline.weight(.medium))
            .lineLimit(1).minimumScaleFactor(0.8)
          if !small && !card.stamp.isEmpty {
            Spacer(minLength: 0)
            stamp(card.stamp)
          }
        }
        .foregroundStyle(.secondary)
        .padding(.horizontal, inset)
        .layoutPriority(2)
        if small && !card.stamp.isEmpty {
          stamp(card.stamp).padding(.horizontal, inset).layoutPriority(2)
        }
        if !card.status.isEmpty {
          Text(verbatim: card.status).font(.caption.weight(.medium)).lineLimit(1)
            .padding(.horizontal, inset).layoutPriority(2)
        }
        if let chart = card.chart, canLabelBars(chart) {
          Bars(chart: chart, ink: ink)
            .padding(.horizontal, inset).padding(.top, 2)
          let byline = [chart.unit, chart.note ?? card.agent].compactMap { $0 }.joined(separator: " · ")
          if !byline.isEmpty && !textSize.isAccessibilitySize && card.status.isEmpty {
            caption(card, byline).padding(.horizontal, inset).padding(.bottom, 12)
          } else {
            Spacer().frame(height: 8)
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
    Text(verbatim: text).font(.caption2).foregroundStyle(.secondary).lineLimit(1).minimumScaleFactor(0.75)
  }

  private func caption(_ card: Card, _ text: String) -> some View {
    HStack(spacing: 6) {
      if let png = card.face, let bytes = Data(base64Encoded: png), let face = UIImage(data: bytes) {
        Image(uiImage: face).resizable().frame(width: 16, height: 16).accessibilityHidden(true)
      }
      Text(verbatim: text).font(.caption).lineLimit(1).minimumScaleFactor(0.8)
    }
  }

  private func canLabelBars(_ chart: Card.Chart) -> Bool {
    let count = chart.points.count
    guard !textSize.isAccessibilitySize, count > 0, count <= (small ? 4 : 8),
      let readings = chart.readings, readings.count == count, chart.labels?.count == count
    else { return false }
    return readings.allSatisfy { $0.count * count <= (small ? 16 : 38) }
  }

  @ViewBuilder private func reading(_ card: Card, _ ink: Color) -> some View {
    if !card.value.isEmpty {
      Text(verbatim: card.value).font(.title.bold()).monospacedDigit()
        .lineLimit(1).minimumScaleFactor(0.55).padding(.horizontal, inset).layoutPriority(2)
    }
    if let delta = card.delta {
      // Use the app's ok and danger inks in each scheme, including against a white widget surface.
      let positive = scheme == .dark ? "#5FC48A" : "#1F7A45"
      let negative = scheme == .dark ? "#F08A80" : "#B42A20"
      Text(verbatim: delta.text).font(.subheadline.weight(.medium))
        .foregroundStyle(accent(delta.up ? positive : negative))
        .lineLimit(1).padding(.horizontal, inset).layoutPriority(1)
    }
    if !card.lines.isEmpty {
      if !card.value.isEmpty, let line = card.lines.first {
        caption(card, line).foregroundStyle(.secondary).padding(.horizontal, inset).layoutPriority(1)
      } else {
        Text(verbatim: card.lines.joined(separator: "\n"))
          .font(.subheadline).foregroundStyle(.secondary).lineLimit(small ? 3 : 4)
          .padding(.horizontal, inset).layoutPriority(1)
      }
    }
    if let chart = card.chart, !chart.points.isEmpty {
      let margin = chart.style == "line" ? 0 : inset
      Plot(chart: chart, ink: ink)
        .padding(.horizontal, margin).padding(.bottom, margin)
        .accessibilityHidden(true)
    } else {
      Spacer(minLength: 0)
    }
  }

  private func accent(_ hex: String) -> Color {
    guard let rgb = UInt32(hex.dropFirst(), radix: 16) else { return .accentColor }
    return Color(red: Double(rgb >> 16) / 255, green: Double((rgb >> 8) & 255) / 255, blue: Double(rgb & 255) / 255)
  }
}

/// Keep the labels as native text and make each column a single VoiceOver element.
private struct Bars: View {
  let chart: Card.Chart
  let ink: Color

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
            Rectangle().fill(Color.secondary.opacity(0.3))
              .frame(height: 0.5).position(x: center, y: baseline)
            Text(verbatim: value).font(.caption2.bold()).lineLimit(1).minimumScaleFactor(0.7)
              .foregroundStyle(focus ? ink : Color.primary)
              .frame(width: box.size.width)
              .position(x: center, y: top + (p < zero ? 9 : -9))
          }
          Text(verbatim: label).font(.caption2).foregroundStyle(focus ? ink : Color.secondary)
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
        context.stroke(Path(marker), with: .color(Color(uiColor: .systemBackground)), lineWidth: 3)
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
