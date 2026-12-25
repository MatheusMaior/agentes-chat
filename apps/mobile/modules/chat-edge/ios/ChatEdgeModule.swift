import ExpoModulesCore
import UIKit

public class ChatEdgeModule: Module {
  public func definition() -> ModuleDefinition {
    Name("ChatEdge")

    Constant("hasDockEdge") {
      if #available(iOS 26.0, *) { return true }
      return false
    }

    Constant("takesPastedImages") { true }

    View(ChatPasteAnchor.self) {
      Events("onPasteImage")
    }

    View(ChatEdgeView.self) {
      Prop("dark") { (view, dark: Bool) in
        view.overrideUserInterfaceStyle = dark ? .dark : .light
      }
      Prop("strengths") { (view, strengths: [Double]) in
        view.setStrengths(strengths)
      }
    }

    View(ChatEdgeScope.self) {}
    View(ChatScrollAnchor.self) {}
    View(ChatDockAnchor.self) {}

    #if targetEnvironment(simulator)
    Function("measureChatPush") {
      let start = CACurrentMediaTime()
      DispatchQueue.main.async {
        ChatPushSampler(start: start).watch()
      }
    }
    #endif
  }
}

/// UIKit copies the mask onto each part of the effect. Masking an ancestor instead makes the blur disappear.
private final class FadeMask: UIView {
  override class var layerClass: AnyClass { CAGradientLayer.self }
}

final class ChatEdgeView: ExpoView {
  private let blur = UIVisualEffectView(effect: UIBlurEffect(style: .systemUltraThinMaterial))
  private let fade = FadeMask()

  required init(appContext: AppContext? = nil) {
    super.init(appContext: appContext)
    isUserInteractionEnabled = false
    addSubview(blur)
  }

  func setStrengths(_ strengths: [Double]) {
    guard let gradient = fade.layer as? CAGradientLayer else { return }
    gradient.colors = strengths.map { UIColor.white.withAlphaComponent(CGFloat($0)).cgColor }
    applyMask()
  }

  override func layoutSubviews() {
    super.layoutSubviews()
    guard blur.frame != bounds else { return }
    blur.frame = bounds
    applyMask()
  }

  private func applyMask() {
    guard !blur.bounds.isEmpty else { return }
    // The mask has to be assigned again after a rotation or a change in the header's height.
    fade.frame = blur.bounds
    blur.mask = nil
    blur.mask = fade
  }
}

/// Pair the list and the composer within one conversation, even when two chats share a window. Either
/// can mount first. UIKit tracks the glass and controls inside the dock as it moves with the keyboard.
///
/// The edge is always the soft one. Left to choose, UIKit takes the hard one as soon as the dock holds words with no
/// glass of their own (a waiting request's card): a flat band cut straight across the conversation at the dock's top.
final class ChatEdgeScope: ExpoView {
  weak var list: UIScrollView? { didSet { updateEdge() } }
  weak var dock: ChatDockAnchor? { didSet { updateEdge() } }
  private var edge: UIInteraction?
  /// The list whose bottom edge this scope made soft, until it gives it back: a scroll view goes to the next screen
  /// with its edges as they were (see `ChatScrollAnchor`).
  private weak var softened: UIScrollView?

  private func updateEdge() {
    if let edge {
      edge.view?.removeInteraction(edge)
      self.edge = nil
    }
    guard #available(iOS 26.0, *) else { return }
    let container = dock?.superview
    let paired = container == nil ? nil : list
    if let was = softened, was !== paired { was.bottomEdgeEffect.style = .automatic }
    softened = paired
    guard let list, let container else { return }
    list.bottomEdgeEffect.style = .soft
    let interaction = UIScrollEdgeElementContainerInteraction()
    interaction.scrollView = list
    interaction.edge = .bottom
    container.addInteraction(interaction)
    edge = interaction
  }
}

private extension UIView {
  var chatScope: ChatEdgeScope? {
    var parent = superview
    while let view = parent {
      if let scope = view as? ChatEdgeScope { return scope }
      parent = view.superview
    }
    return nil
  }
}

/// A marker inside the composer's non-collapsible container. Removing it restores the list's own edge.
final class ChatDockAnchor: ExpoView {
  private weak var scope: ChatEdgeScope?

  override func didMoveToWindow() {
    super.didMoveToWindow()
    if scope?.dock === self { scope?.dock = nil }
    scope = window == nil ? nil : chatScope
    scope?.dock = self
  }
}

/// Turns iOS 26's top scroll edge off on the conversation's list while it is on screen: the conversation draws its own
/// soft edge past the name, and the system's ended at the bar's foot, halfway through the name pill. The list's
/// permanent header holds this view, which finds the actual enclosing scroll view even under the keyboard controller
/// and a wallpaper (a screen's options reach only the first scroll view the navigator finds, often before the list
/// is mounted).
///
/// The edge goes back on as the conversation leaves the window (popped, or covered by a pushed screen) and off again
/// when it comes back. React Native hands a scroll view that leaves the screen to the next screen that mounts one, its
/// edges as they were (`prepareForRecycle` never resets them): a list left with its edge off took the system's edge
/// effect from under that screen's bar (You, Settings, an agent's page), and its rows passed sharp under the title and
/// the clock.
final class ChatScrollAnchor: ExpoView {
  private weak var scope: ChatEdgeScope?
  /// The list whose top edge this view turned off, until it gives it back.
  private weak var list: UIScrollView?

  override func didMoveToWindow() {
    super.didMoveToWindow()
    guard #available(iOS 26.0, *) else { return }
    let scroll = window == nil ? nil : enclosingScrollView()
    if let was = list, was !== scroll {
      was.topEdgeEffect.isHidden = false
      if scope?.list === was { scope?.list = nil }
    }
    list = scroll
    scope = scroll == nil ? nil : chatScope
    guard let scroll else { return }
    scope?.list = scroll
    scroll.topEdgeEffect.isHidden = true
    #if targetEnvironment(simulator)
    ChatPushSampler.list = scroll
    #endif
  }

  private func enclosingScrollView() -> UIScrollView? {
    var parent = superview
    while let view = parent {
      if let scroll = view as? UIScrollView { return scroll }
      parent = view.superview
    }
    return nil
  }
}
