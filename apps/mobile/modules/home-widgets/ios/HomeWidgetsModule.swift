import ExpoModulesCore
import WidgetKit

/// The app writes one small file for WidgetKit, in the same app group as the Live Activity (ADR 0307).
/// No session or workspace identifiers cross into the extension.
public class HomeWidgetsModule: Module {
  private var file: URL? {
    guard let group = Bundle.main.object(forInfoDictionaryKey: "ExpoWidgetsAppGroupIdentifier") as? String,
      let container = FileManager.default.containerURL(forSecurityApplicationGroupIdentifier: group)
    else { return nil }
    return container.appendingPathComponent("HomeCards.json")
  }

  public func definition() -> ModuleDefinition {
    Name("HomeWidgets")

    Function("read") { () -> String? in
      guard let url = self.file else { return nil }
      return try? String(contentsOf: url, encoding: .utf8)
    }

    Function("replace") { (json: String) -> Bool in
      guard var url = self.file else { return false }
      do {
        if json == "[]" {
          if FileManager.default.fileExists(atPath: url.path) { try FileManager.default.removeItem(at: url) }
        } else {
          try Data(json.utf8).write(to: url, options: [.atomic, .completeFileProtectionUntilFirstUserAuthentication])
          var values = URLResourceValues()
          values.isExcludedFromBackup = true
          try url.setResourceValues(values)
        }
        WidgetCenter.shared.reloadTimelines(ofKind: "DashboardWidget")
        return true
      } catch {
        return false
      }
    }
  }
}
