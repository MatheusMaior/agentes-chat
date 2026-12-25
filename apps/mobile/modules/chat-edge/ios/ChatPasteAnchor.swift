import ExpoModulesCore
import UIKit
import UniformTypeIdentifiers

/// A marker beside the composer's field: while on screen, the field takes pasted pictures too (a plain text view drops
/// them) and hands each one over as a file. Text pastes as ever. The field gets its own paste back as the marker leaves
/// the window: React Native reuses the text view on other screens and never resets these.
final class ChatPasteAnchor: ExpoView, UITextPasteDelegate {
  let onPasteImage = EventDispatcher()
  private weak var field: UITextView?
  private var ownPaste: UIPasteConfiguration?

  override func didMoveToWindow() {
    super.didMoveToWindow()
    let next = window == nil ? nil : nearestField()
    guard next !== field else { return }
    if let was = field, was.pasteDelegate === self {
      was.pasteDelegate = nil
      was.pasteConfiguration = ownPaste
    }
    field = next
    guard let next else { return }
    ownPaste = next.pasteConfiguration
    let text = [UTType.text.identifier, UTType.url.identifier]
    let accepted = (ownPaste?.acceptableTypeIdentifiers ?? text) + [UTType.image.identifier]
    next.pasteConfiguration = UIPasteConfiguration(acceptableTypeIdentifiers: accepted)
    next.pasteDelegate = self
  }

  func textPasteConfigurationSupporting(
    _ textPasteConfigurationSupporting: UITextPasteConfigurationSupporting,
    transform item: UITextPasteItem
  ) {
    let provider = item.itemProvider
    // Words copied with a picture of themselves (a spreadsheet's cells) are words.
    guard !provider.hasItemConformingToTypeIdentifier(UTType.text.identifier),
          let type = provider.registeredTypeIdentifiers.first(where: { UTType($0)?.conforms(to: .image) == true })
    else {
      item.setDefaultResult()
      return
    }
    item.setNoResult()
    provider.loadDataRepresentation(forTypeIdentifier: type) { [weak self] data, _ in
      guard let data, let file = Self.save(data, type: UTType(type)) else { return }
      DispatchQueue.main.async { self?.onPasteImage(file) }
    }
  }

  /// As copied when every browser draws it, else as a JPEG.
  private static func save(_ data: Data, type: UTType?) -> [String: Any]? {
    guard let image = UIImage(data: data) else { return nil }
    let asIs = type.flatMap { [UTType.png, .jpeg, .gif, .webP].contains($0) ? $0 : nil }
    guard let bytes = asIs == nil ? image.jpegData(compressionQuality: 0.9) : data else { return nil }
    let kept = asIs ?? .jpeg
    let dir = FileManager.default.temporaryDirectory.appendingPathComponent("pasted/\(UUID().uuidString)")
    let file = dir.appendingPathComponent("image").appendingPathExtension(for: kept)
    do {
      try FileManager.default.createDirectory(at: dir, withIntermediateDirectories: true)
      try bytes.write(to: file)
    } catch {
      return nil
    }
    return [
      "uri": file.absoluteString,
      "name": file.lastPathComponent,
      "type": kept.preferredMIMEType ?? "image/jpeg",
      "size": bytes.count,
      "width": image.size.width * image.scale,
      "height": image.size.height * image.scale,
    ]
  }

  /// The text view under the closest parent that holds one: the field this marker was put beside.
  private func nearestField() -> UITextView? {
    var parent = superview
    while let view = parent {
      if let found = Self.textView(in: view) { return found }
      parent = view.superview
    }
    return nil
  }

  private static func textView(in view: UIView) -> UITextView? {
    if let found = view as? UITextView { return found }
    for child in view.subviews {
      if let found = textView(in: child) { return found }
    }
    return nil
  }
}
