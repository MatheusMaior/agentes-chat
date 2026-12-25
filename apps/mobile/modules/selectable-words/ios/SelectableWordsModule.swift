import ExpoModulesCore
import UIKit

/// "Select text" in a message's menu (ADR 0310, addendum of 2026-12-16): the message's words in the system's own text
/// view, so the system selects them as anywhere else (a hold on a word, the handles, the loupe) and its edit menu over
/// the passage keeps Copy, Look Up, Translate and Share, with "Quote" right after Copy. What it draws (the words, their
/// runs and paragraphs and the look) comes worked out from JavaScript (`select-words.ts`).
public class SelectableWordsModule: Module {
  public func definition() -> ModuleDefinition {
    Name("SelectableWords")

    View(SelectableWordsView.self) {
      Events("onQuote", "onHeight")

      Prop("content") { (view, json: String) in
        view.setContent(json)
      }

      Prop("quoteLabel") { (view, label: String) in
        view.quoteLabel = label
      }
    }
  }
}

struct WordsRun: Decodable {
  let start: Int
  let end: Int
  let bold: Bool?
  let italic: Bool?
  let mono: Bool?
  let link: Bool?
  let plate: Bool?
  let tone: String?
  let size: String?
}

struct WordsParagraph: Decodable {
  let start: Int
  let end: Int
  let gap: Double
  let indent: Double
  let marker: String?
  let markerIndent: Double?
  let hang: Bool?
  let line: String
}

struct WordsLook: Decodable {
  let size: Double
  let line: Double
  let headingSize: Double
  let headingLine: Double
  let codeSize: Double
  let codeLine: Double
  let markerGap: Double
  let ink: Int64
  let ink2: Int64
  let muted: Int64
  let faint: Int64
  let plate: Int64
}

struct WordsContent: Decodable {
  let text: String
  let runs: [WordsRun]
  let paragraphs: [WordsParagraph]
  let look: WordsLook
}

/// A color React Native sends as one ARGB number.
private func argb(_ value: Int64) -> UIColor {
  let v = UInt32(truncatingIfNeeded: value)
  return UIColor(
    red: CGFloat((v >> 16) & 0xff) / 255,
    green: CGFloat((v >> 8) & 0xff) / 255,
    blue: CGFloat(v & 0xff) / 255,
    alpha: CGFloat((v >> 24) & 0xff) / 255
  )
}

final class SelectableWordsView: ExpoView, UITextViewDelegate {
  let onQuote = EventDispatcher()
  let onHeight = EventDispatcher()
  var quoteLabel = ""

  private let words = UITextView()
  /// The height last said, and at what width: said again only when either changes.
  private var said: CGSize = .zero

  required init(appContext: AppContext? = nil) {
    super.init(appContext: appContext)
    words.isEditable = false
    words.isSelectable = true
    // As tall as its words: the sheet scrolls them.
    words.isScrollEnabled = false
    words.backgroundColor = .clear
    words.textContainerInset = .zero
    words.textContainer.lineFragmentPadding = 0
    words.dataDetectorTypes = []
    words.adjustsFontForContentSizeCategory = false
    words.delegate = self
    // A hold on the selection adjusts it; it never lifts the words to drag them away.
    words.textDragInteraction?.isEnabled = false
    addSubview(words)
  }

  func setContent(_ json: String) {
    guard let data = json.data(using: .utf8),
          let content = try? JSONDecoder().decode(WordsContent.self, from: data) else { return }
    words.attributedText = attributed(content)
    said = .zero
    setNeedsLayout()
    sayHeight()
  }

  override var bounds: CGRect {
    didSet {
      // The width comes with the first layout, before the view is on the screen: the height is said then, so the sheet
      // opens at it.
      if bounds.width != oldValue.width { sayHeight() }
    }
  }

  override func layoutSubviews() {
    super.layoutSubviews()
    words.frame = bounds
    sayHeight()
  }

  /// Says the words' height at the view's width when it changed, and again while the view isn't at it yet (a first
  /// word lost before the view could send it would leave the words with no room for good).
  private func sayHeight() {
    let width = bounds.width
    guard width > 0 else { return }
    let height = ceil(words.sizeThatFits(CGSize(width: width, height: .greatestFiniteMagnitude)).height)
    let changed = width != said.width || abs(height - said.height) >= 0.5
    guard changed || abs(bounds.height - height) >= 0.5 else { return }
    said = CGSize(width: width, height: height)
    onHeight(["height": height])
  }

  // MARK: - The edit menu

  func textView(
    _ textView: UITextView,
    editMenuForTextIn range: NSRange,
    suggestedActions: [UIMenuElement]
  ) -> UIMenu? {
    guard range.length > 0, !quoteLabel.isEmpty else { return nil }
    let quote = UIAction(title: quoteLabel) { [weak self] _ in
      self?.quote(range)
    }
    return UIMenu(children: SelectableWordsView.placing(quote, in: suggestedActions))
  }

  /// iOS 26's form of the same question (a selection may be several ranges): one range is quoted as above.
  @available(iOS 26.0, *)
  func textView(
    _ textView: UITextView,
    editMenuForTextInRanges ranges: [NSValue],
    suggestedActions: [UIMenuElement]
  ) -> UIMenu? {
    guard ranges.count == 1, let range = ranges.first?.rangeValue else { return nil }
    return self.textView(textView, editMenuForTextIn: range, suggestedActions: suggestedActions)
  }

  /// `quote` right after Copy: inside the group that holds it, or after it at the top; first when there is no Copy.
  static func placing(_ quote: UIMenuElement, in elements: [UIMenuElement]) -> [UIMenuElement] {
    let isCopy = { (element: UIMenuElement) -> Bool in
      (element as? UICommand)?.action == #selector(UIResponderStandardEditActions.copy(_:))
    }
    if let at = elements.firstIndex(where: isCopy) {
      var out = elements
      out.insert(quote, at: at + 1)
      return out
    }
    for (i, element) in elements.enumerated() {
      guard let group = element as? UIMenu else { continue }
      let placed = placing(quote, in: group.children)
      guard placed.count > group.children.count, placed.first !== quote else { continue }
      var out = elements
      out[i] = group.replacingChildren(placed)
      return out
    }
    return [quote] + elements
  }

  private func quote(_ range: NSRange) {
    let text = words.attributedText.string as NSString
    guard range.location != NSNotFound, NSMaxRange(range) <= text.length else { return }
    let passage = text.substring(with: range)
    words.selectedTextRange = nil
    onQuote(["text": passage])
  }

  // MARK: - Drawing the words

  private func attributed(_ content: WordsContent) -> NSAttributedString {
    let look = content.look
    let out = NSMutableAttributedString(string: content.text)
    let length = out.length
    let body = UIFont.systemFont(ofSize: look.size)
    out.addAttributes([.font: body, .foregroundColor: argb(look.ink2)], range: NSRange(location: 0, length: length))

    for run in content.runs {
      guard let range = clamped(run.start, run.end, length) else { continue }
      let size = run.size == "heading" ? look.headingSize : run.size == "code" ? look.codeSize : look.size
      let bold = run.bold == true
      var font: UIFont
      if run.mono == true {
        // The theme's mono face (Menlo), as code reads in a conversation.
        font = UIFont(name: bold ? "Menlo-Bold" : "Menlo-Regular", size: size)
          ?? .monospacedSystemFont(ofSize: size, weight: bold ? .semibold : .regular)
      } else {
        font = .systemFont(ofSize: size, weight: bold ? .semibold : .regular)
      }
      if run.italic == true,
         let italic = font.fontDescriptor.withSymbolicTraits(font.fontDescriptor.symbolicTraits.union(.traitItalic)) {
        font = UIFont(descriptor: italic, size: size)
      }
      out.addAttribute(.font, value: font, range: range)
      if let tone = run.tone { out.addAttribute(.foregroundColor, value: color(tone, look), range: range) }
      if run.link == true {
        out.addAttribute(.underlineStyle, value: NSUnderlineStyle.single.rawValue, range: range)
        out.addAttribute(.underlineColor, value: argb(look.faint), range: range)
      }
      if run.plate == true { out.addAttribute(.backgroundColor, value: argb(look.plate), range: range) }
    }

    for paragraph in content.paragraphs {
      guard let range = clamped(paragraph.start, paragraph.end, length, empty: true) else { continue }
      let line = paragraph.line == "heading" ? look.headingLine : paragraph.line == "code" ? look.codeLine : look.line
      let markerIndent = paragraph.markerIndent ?? 0
      var indent = paragraph.indent
      if let marker = paragraph.marker {
        let width = Double((marker as NSString).size(withAttributes: [.font: body]).width)
        indent = max(indent, markerIndent + (width + look.markerGap).rounded(.up))
      }
      let style = NSMutableParagraphStyle()
      style.minimumLineHeight = line
      style.maximumLineHeight = line
      style.paragraphSpacingBefore = paragraph.gap
      style.headIndent = indent
      style.firstLineHeadIndent = paragraph.hang == true ? markerIndent : indent
      if indent > 0 {
        style.tabStops = [NSTextTab(textAlignment: .natural, location: indent)]
        style.defaultTabInterval = indent
      }
      // The paragraph's line break carries its style too, so an empty line keeps its room.
      let styled = NSRange(location: range.location, length: min(range.length + 1, length - range.location))
      out.addAttribute(.paragraphStyle, value: style, range: styled)
      // The words in the middle of their line, as React Native sets a line height: the line's extra room split above
      // and under them.
      var tallest = 0.0
      out.enumerateAttribute(.font, in: styled) { value, _, _ in
        if let font = value as? UIFont { tallest = max(tallest, Double(font.lineHeight)) }
      }
      if line > tallest, styled.length > 0 {
        out.addAttribute(.baselineOffset, value: (line - tallest) / 2, range: styled)
      }
    }
    return out
  }

  private func color(_ tone: String, _ look: WordsLook) -> UIColor {
    switch tone {
    case "ink": return argb(look.ink)
    case "muted": return argb(look.muted)
    case "faint": return argb(look.faint)
    default: return argb(look.ink2)
    }
  }

  /// `start..<end` within the text, as an NSRange (UTF-16, as JavaScript counts); nil when out of it or empty.
  private func clamped(_ start: Int, _ end: Int, _ length: Int, empty: Bool = false) -> NSRange? {
    let from = max(0, min(start, length))
    let to = max(from, min(end, length))
    guard empty || to > from else { return nil }
    return NSRange(location: from, length: to - from)
  }
}
