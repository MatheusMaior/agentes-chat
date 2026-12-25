import ExpoModulesCore
import UIKit

/// The sky's drawings, a texel a cell: the GPU draws them large with no smoothing, so a whole screen of sky keeps about
/// 100 KB, and moving one draws nothing again. Kept from JavaScript's thread, shown on the main one.
final class PixelPictures {
  static let shared = PixelPictures()

  /// What is kept at most. A view holds on to the picture it shows: one let go of here never goes blank there.
  private static let most = 12 * 1024 * 1024

  private static let bayer: [Float] = [0, 8, 2, 10, 12, 4, 14, 6, 3, 11, 1, 9, 15, 7, 13, 5].map { ($0 + 0.5) / 16 }

  /// The dither's threshold at a cell (`packages/ui/src/sky/bayer.ts`).
  private static func threshold(_ x: Int, _ y: Int) -> Float { bayer[((y & 3) << 2) | (x & 3)] }

  private let lock = NSLock()
  private var pictures: [String: CGImage] = [:]
  /// The one asked for longest ago first.
  private var order: [String] = []
  private var bytes = 0

  func picture(_ key: String) -> CGImage? {
    lock.lock()
    defer { lock.unlock() }
    guard let found = pictures[key] else { return nil }
    order.removeAll { $0 == key }
    order.append(key)
    return found
  }

  /// `cells`: red, green, blue and alpha of each (the colors already multiplied by it), row by row.
  func keep(_ key: String, columns: Int, cells: Data) -> Bool {
    guard let image = Self.image(cells, columns: columns) else { return false }
    lock.lock()
    defer { lock.unlock() }
    if let was = pictures[key] { bytes -= was.bytesPerRow * was.height }
    pictures[key] = image
    bytes += image.bytesPerRow * image.height
    order.removeAll { $0 == key }
    order.append(key)
    while bytes > Self.most, order.count > 1 {
      let oldest = order.removeFirst()
      if let gone = pictures.removeValue(forKey: oldest) { bytes -= gone.bytesPerRow * gone.height }
    }
    return true
  }

  /// A field of sky. `lines` holds four numbers a row: how deep the sky is there, where its wave stands, how much deeper
  /// it gets toward the right and how much of the row shows. `tones`: three bytes each, the ground's own first.
  func dither(_ key: String, columns: Int, lines: [Float], tones: [UInt8], wave: Float) -> Bool {
    let rows = lines.count / 4
    let last = tones.count / 3 - 1
    guard columns > 0, rows > 0, last >= 0 else { return false }
    var cells = [UInt8](repeating: 0, count: columns * rows * 4)
    for y in 0..<rows {
      let level = lines[y * 4]
      let phase = lines[y * 4 + 1]
      let tilt = lines[y * 4 + 2]
      let shown = lines[y * 4 + 3]
      for x in 0..<columns {
        let edge = Self.threshold(x, y)
        if shown <= edge * 0.98 + 0.01 { continue }
        let across = Float(x) / Float(columns)
        let ripple: Float = wave * sin(across * 5 + phase)
        let field: Float = level + ripple + tilt * across
        let deep: Float = min(max(field, 0), 1) * Float(last)
        let low = Int(deep)
        let tone = min(last, low + (deep - Float(low) > edge ? 1 : 0)) * 3
        let at = (y * columns + x) * 4
        cells[at] = tones[tone]
        cells[at + 1] = tones[tone + 1]
        cells[at + 2] = tones[tone + 2]
        cells[at + 3] = 255
      }
    }
    return keep(key, columns: columns, cells: Data(cells))
  }

  private static func image(_ cells: Data, columns: Int) -> CGImage? {
    guard columns > 0, cells.count >= columns * 4, cells.count % (columns * 4) == 0,
          let space = CGColorSpace(name: CGColorSpace.sRGB),
          let provider = CGDataProvider(data: cells as CFData) else { return nil }
    return CGImage(
      width: columns,
      height: cells.count / (columns * 4),
      bitsPerComponent: 8,
      bitsPerPixel: 32,
      bytesPerRow: columns * 4,
      space: space,
      bitmapInfo: CGBitmapInfo(rawValue: CGImageAlphaInfo.premultipliedLast.rawValue),
      provider: provider,
      decode: nil,
      shouldInterpolate: false,
      intent: .defaultIntent
    )
  }

  /// `image` coming in cell by cell from (`x`, `y`) outward, in the dither's own steps: `count` pictures, the first with
  /// nothing on it. `reach`: how many cells away it is all there.
  static func opening(_ image: CGImage, x: Double, y: Double, reach: Double, count: Int) -> [CGImage] {
    guard count > 1, reach > 0, let whole = image.dataProvider?.data as Data? else { return [] }
    let columns = image.width
    let rows = image.height
    guard whole.count >= columns * rows * 4 else { return [] }
    var turn = [Float](repeating: 0, count: columns * rows)
    for row in 0..<rows {
      let down = Float(Double(row) - y)
      for column in 0..<columns {
        let along = Float(Double(column) - x)
        let away: Float = (along * along + down * down).squareRoot() / Float(reach)
        turn[row * columns + column] = away + 0.42 * threshold(column, row)
      }
    }
    var cells = [UInt8](repeating: 0, count: columns * rows * 4)
    var pictures: [CGImage] = []
    pictures.reserveCapacity(count)
    whole.withUnsafeBytes { (from: UnsafeRawBufferPointer) in
      var before: Float = 0
      for step in 0..<count {
        let left = 1 - Float(step) / Float(count - 1)
        let out = (1 - left * left * left) * 1.5
        for cell in 0..<(columns * rows) where turn[cell] < out && turn[cell] >= before {
          let at = cell * 4
          cells[at] = from[at]
          cells[at + 1] = from[at + 1]
          cells[at + 2] = from[at + 2]
          cells[at + 3] = from[at + 3]
        }
        before = out
        if let picture = Self.image(Data(cells), columns: columns) { pictures.append(picture) }
      }
    }
    return pictures
  }
}

/// The one clock of what goes by in the sky (`PixelPictureView`'s `drift`), so the splash's clouds and the header's stand
/// in the same places: about ten steps a second at the sky's own pace, every frame while the wind blows. It runs only
/// while something that goes by is on the screen. Main thread only.
final class SkyClock: NSObject {
  static let shared = SkyClock()

  /// How much faster the sky goes by in the wind, and how soon it gets there.
  private static let gust = 26.0
  private static let ease = 0.26
  /// A late frame moves the sky on by this much at most.
  private static let longest = 0.25

  /// How far the sky has gone by, in seconds of its own pace.
  private(set) var gone = 0.0
  private var wind = 0.0
  private var blowing = false
  private var quick = false
  private var last = 0.0
  private var link: CADisplayLink?
  private let views = NSHashTable<PixelPictureView>.weakObjects()

  func add(_ view: PixelPictureView) {
    views.add(view)
    guard link == nil else { return }
    last = 0
    let started = CADisplayLink(target: self, selector: #selector(tick(_:)))
    link = started
    pace(blowing)
    started.add(to: .main, forMode: .common)
  }

  func remove(_ view: PixelPictureView) {
    views.remove(view)
  }

  func blow(_ next: Bool) {
    blowing = next
    if next { pace(true) }
  }

  private func pace(_ next: Bool) {
    quick = next
    link?.preferredFrameRateRange = next ? CAFrameRateRange.default : CAFrameRateRange(minimum: 8, maximum: 15, preferred: 10)
  }

  @objc private func tick(_ link: CADisplayLink) {
    let moving = views.allObjects
    if moving.isEmpty {
      link.invalidate()
      self.link = nil
      return
    }
    let step = last == 0 ? 0 : min(max(link.timestamp - last, 0), Self.longest)
    last = link.timestamp
    wind += ((blowing ? 1 : 0) - wind) * (1 - exp(-step / Self.ease))
    if !blowing, wind < 0.004 {
      wind = 0
      if quick { pace(false) }
    }
    gone += step * (1 + Self.gust * wind)
    for view in moving { view.place() }
  }
}

/// One of those drawings, as large as the view. It can go by on its own (`drift`) and come in once as it first shows
/// (`rise`, `open`), with nothing to do for JavaScript: what comes in is Core Animation's own work, which goes on while
/// the app is busy mounting a screen.
final class PixelPictureView: ExpoView {
  /// The pictures a second of what opens (`open`).
  private static let openingRate = 45.0

  private let cells = UIView()
  private var key = ""
  private var image: CGImage?
  private var moving = false
  private var drift: [Double] = []
  private var rises: [Double] = []
  private var opens: [Double] = []
  private var came = false

  required init(appContext: AppContext? = nil) {
    super.init(appContext: appContext)
    isUserInteractionEnabled = false
    cells.isUserInteractionEnabled = false
    cells.layer.magnificationFilter = .nearest
    cells.layer.minificationFilter = .nearest
    addSubview(cells)
  }

  func setPicture(_ next: String) {
    guard next != key || image == nil else { return }
    key = next
    image = PixelPictures.shared.picture(next)
    cells.layer.contents = image
  }

  /// Smoothed, for a drawing already at the screen's own pixels.
  func setSmooth(_ smooth: Bool) {
    cells.layer.magnificationFilter = smooth ? .linear : .nearest
    cells.layer.minificationFilter = smooth ? .linear : .nearest
  }

  func setMoving(_ next: Bool) {
    moving = next
    follow()
  }

  /// How many points it goes by in a second, how long its way is, where on it it starts and how far that is off the
  /// view's left edge.
  func setDrift(_ next: [Double]) {
    drift = next.count == 4 && next[1] > 0 ? next : []
    follow()
  }

  /// Up from so many points lower and out of nothing, after a wait, in so long (both in ms).
  func setRise(_ next: [Double]) {
    rises = next.count == 3 ? next : []
  }

  /// Out of nothing from a cell outward: its column and row, how many cells away it is all there, a wait and how long it
  /// takes (both in ms).
  func setOpen(_ next: [Double]) {
    opens = next.count == 5 ? next : []
  }

  override func layoutSubviews() {
    super.layoutSubviews()
    // Never its frame: it may stand moved.
    if cells.bounds.size != bounds.size { cells.bounds = CGRect(origin: .zero, size: bounds.size) }
    let middle = CGPoint(x: bounds.midX, y: bounds.midY)
    if cells.center != middle { cells.center = middle }
  }

  override func didMoveToWindow() {
    super.didMoveToWindow()
    follow()
    guard window != nil, !came else { return }
    came = true
    comeIn()
  }

  private func follow() {
    if moving, !drift.isEmpty, window != nil {
      SkyClock.shared.add(self)
    } else {
      SkyClock.shared.remove(self)
    }
    place()
  }

  /// Where the sky has taken it, in whole pixels of the screen: its cells stay even.
  func place() {
    var x = 0.0
    if drift.count == 4 {
      let way = drift[1]
      let along = drift[2] - drift[0] * SkyClock.shared.gone
      let scale = Double(max(1, window?.screen.scale ?? 1))
      x = ((along - way * (along / way).rounded(.down) - drift[3]) * scale).rounded() / scale
    }
    if cells.transform.tx != CGFloat(x) { cells.transform = CGAffineTransform(translationX: CGFloat(x), y: 0) }
  }

  private func comeIn() {
    let now = cells.layer.convertTime(CACurrentMediaTime(), from: nil)
    if rises.count == 3 {
      let up = CABasicAnimation(keyPath: "position.y")
      up.isAdditive = true
      up.fromValue = rises[0]
      up.toValue = 0
      let show = CABasicAnimation(keyPath: "opacity")
      show.fromValue = 0
      show.toValue = 1
      for (name, animation) in [("up", up), ("show", show)] {
        animation.beginTime = now + rises[1] / 1000
        animation.duration = rises[2] / 1000
        animation.timingFunction = CAMediaTimingFunction(controlPoints: 0.22, 1, 0.36, 1)
        animation.fillMode = .backwards
        cells.layer.add(animation, forKey: name)
      }
    }
    if opens.count == 5, let image {
      let long = opens[4] / 1000
      let pictures = PixelPictures.opening(
        image, x: opens[0], y: opens[1], reach: opens[2], count: max(2, Int((long * Self.openingRate).rounded())))
      guard !pictures.isEmpty else { return }
      let show = CAKeyframeAnimation(keyPath: "contents")
      show.values = pictures
      show.calculationMode = .discrete
      show.beginTime = now + opens[3] / 1000
      show.duration = long
      show.fillMode = .backwards
      cells.layer.add(show, forKey: "open")
    }
  }
}
