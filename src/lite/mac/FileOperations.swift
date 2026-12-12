import Darwin
import Foundation

/// Called on a background queue. Only mac-walker performs permanent removal.
struct FileOperations {
    let helper: URL
    private let home: String
    private let temp: String

    init(helper: URL, home: String = FileManager.default.homeDirectoryForCurrentUser.path,
         temp: String = FileManager.default.temporaryDirectory.path) {
        self.helper = helper
        self.home = home
        self.temp = (try? Self.resolved(temp)) ?? temp
    }

    private enum Failure: String, LocalizedError {
        case invalid = "invalid-path"
        case unavailable = "path-unavailable"
        case protected = "protected-folder"
        case cache = "not-a-cache-directory"
        case trash = "unexpected-trash-directory"
        case helper = "native-operation-failed"
        case mode = "unsupported-mode"
        var errorDescription: String? { rawValue }
    }

    private struct Mount: Decodable {
        let root: String
        let label: String
        let fs: String
        let local: Bool
    }

    private static func resolved(_ path: String) throws -> String {
        guard path.hasPrefix("/"), !path.utf8.contains(0) else { throw Failure.invalid }
        guard let raw = realpath(path, nil) else { throw Failure.unavailable }
        defer { free(raw) }
        guard let result = String(validatingUTF8: raw) else { throw Failure.invalid }
        return result
    }

    private func info(_ path: String) throws -> stat {
        var st: stat = .init()
        guard lstat(path, &st) == 0 else { throw Failure.unavailable }
        return st
    }

    private func directory(_ st: stat) -> Bool {
        st.st_mode & mode_t(S_IFMT) == mode_t(S_IFDIR)
    }

    // An allowlist must not equate different names on a case-sensitive filesystem.
    private func within(_ path: String, _ root: String) -> Bool {
        path.utf8.elementsEqual(root.utf8) || path.utf8.starts(with: (root == "/" ? "/" : root + "/").utf8)
    }

    private func run(_ arguments: [String], output: (Data) -> Void) throws {
        let task = Process()
        task.executableURL = helper
        task.arguments = arguments
        let pipe = Pipe()
        task.standardOutput = pipe
        task.standardError = FileHandle.nullDevice
        try task.run()
        while true {
            let chunk = pipe.fileHandleForReading.availableData
            if chunk.isEmpty { break }
            output(chunk)
        }
        task.waitUntilExit()
        guard task.terminationReason == .exit, task.terminationStatus == 0 else { throw Failure.helper }
    }

    private func mounts() throws -> [Mount] {
        var bytes = Data()
        try run(["--volumes"]) { bytes.append($0) }
        let mounts = try JSONDecoder().decode([Mount].self, from: bytes)
        guard mounts.contains(where: { $0.root == "/" }) else { throw Failure.helper }
        return mounts
    }

    func space(_ path: String) throws -> [String: Any] {
        guard path.hasPrefix("/"), !path.utf8.contains(0) else { throw Failure.invalid }
        let values = try FileManager.default.attributesOfFileSystem(forPath: path)
        guard let total = values[.systemSize] as? NSNumber, let available = values[.systemFreeSize] as? NSNumber else {
            throw Failure.unavailable
        }
        return ["total": total.doubleValue, "free": max(0, available.doubleValue)]
    }

    func drives() throws -> [[String: Any]] {
        try mounts().compactMap { mount -> [String: Any]? in
            let root = mount.root
            let parts = root.split(separator: "/")
            let external = parts.count == 2 && parts[0] == "Volumes" && !parts[1].hasPrefix(".")
            guard root == "/" || external || root.hasPrefix("/Network/Servers/"),
                  var row = try? space(root), let total = row["total"] as? Double, total > 0 else { return nil }
            row["root"] = root
            row["label"] = mount.label
            row["fs"] = mount.fs
            row["kind"] = mount.local ? (root == "/" ? "fixed" : "removable") : "network"
            row["system"] = root == "/"
            return row
        }
    }

    private var cacheRoots: [String] { [home + "/Library/Caches", home + "/.cache", temp] }

    private func trashPath(_ volume: String) -> String {
        volume == "/" ? home + "/.Trash" : volume + "/.Trashes/" + String(getuid())
    }

    func scope(_ input: String) throws -> [String: Any] {
        var root = try Self.resolved(input)
        let st = try info(root)
        guard directory(st) else { throw Failure.invalid }
        let data = "/System/Volumes/Data"
        if root == data {
            root = "/"
        } else if within(root, data) {
            let alias = String(root.dropFirst(data.count))
            if let visible = try? info(alias), st.st_dev == visible.st_dev, st.st_ino == visible.st_ino {
                root = alias
            }
        }
        var volume = "/"
        for mount in try mounts() where mount.root.utf8.count > volume.utf8.count && within(root, mount.root) {
            volume = mount.root
        }
        var result = try space(root)
        result["root"] = root
        result["volume"] = volume
        result["isVolume"] = root == volume
        result["home"] = home
        result["temp"] = temp
        result["trashPath"] = trashPath(volume)
        result["cacheRoots"] = cacheRoots
        return result
    }

    // Deny protected names even on volumes with case-insensitive lookup.
    private func protected(_ path: String) -> Bool {
        let p = path.decomposedStringWithCanonicalMapping.lowercased()
        let h = home.decomposedStringWithCanonicalMapping.lowercased()
        if within(home, path) || within(temp, path) { return true }
        if ["/", "/volumes", "/users", "/applications", "/library", "/opt"].contains(p) { return true }
        let parts = p.split(separator: "/")
        if parts.count == 2 && parts[0] == "volumes" { return true }
        if parts.contains(".trash") || parts.contains(".trashes") { return true }
        let system = ["/system", "/bin", "/sbin", "/usr", "/private", "/dev", "/cores", "/network"]
        if system.contains(where: { within(p, $0) }) && !within(path, temp) { return true }
        if within(p, "/users") && !within(path, home) { return true }
        let shared = ["apple", "preferences", "keychains", "launchagents", "launchdaemons"]
        if shared.contains(where: { within(p, "/library/" + $0) }) { return true }
        let roots = ["desktop", "documents", "downloads", "pictures", "movies", "music", "public",
                     "applications", "library", "library/application support"]
        if p == h || roots.contains(where: { p == h + "/" + $0 }) { return true }
        let personal = ["accounts", "application support/mobilesync", "calendars", "cloudstorage", "keychains",
                        "mail", "messages", "mobile documents", "preferences"]
        return within(p, h + "/.ssh") || within(p, h + "/.gnupg") ||
            personal.contains(where: { within(p, h + "/library/" + $0) })
    }

    private struct Target {
        let path: String
        let parent: String
        let name: String
        let st: stat
    }

    private func target(_ path: String, emptying volume: String? = nil) throws -> Target {
        guard path.hasPrefix("/"), !path.utf8.contains(0) else { throw Failure.invalid }
        let parts = path.split(separator: "/", omittingEmptySubsequences: false).dropFirst()
        guard let name = parts.last, !parts.contains(where: { $0.isEmpty || $0 == "." || $0 == ".." }) else {
            throw Failure.invalid
        }
        if volume == nil && protected(path) { throw Failure.protected }
        let parent = "/" + parts.dropLast().joined(separator: "/")
        // Require the original parent to match its canonical spelling byte for byte.
        let realParent = try Self.resolved(parent)
        guard realParent.utf8.elementsEqual(parent.utf8) else { throw Failure.protected }
        let st = try info(path)
        let parentStat = try info(parent)
        guard directory(parentStat), st.st_dev == parentStat.st_dev else { throw Failure.protected }
        if let volume = volume {
            let disk = try info(volume == "/" ? home : volume)
            guard path.utf8.elementsEqual(trashPath(volume).utf8), directory(st), st.st_uid == getuid(),
                  st.st_dev == disk.st_dev, try Self.resolved(path).utf8.elementsEqual(path.utf8) else {
                throw Failure.trash
            }
        }
        return Target(path: path, parent: parent, name: String(name), st: st)
    }

    private func cacheDirectory(_ target: Target) -> Bool {
        guard directory(target.st), let actual = try? Self.resolved(target.path),
              actual.utf8.elementsEqual(target.path.utf8) else { return false }
        return cacheRoots.contains { root in
            guard within(actual, root), let st = try? info(root), directory(st),
                  let real = try? Self.resolved(root) else { return false }
            return real.utf8.elementsEqual(root.utf8)
        }
    }

    private func remove(_ entry: Target, contents: Bool, progress: (Int) -> Void) throws {
        let args = ["--remove", contents ? "contents" : "permanent", entry.parent, entry.name,
                    String(entry.st.st_dev), String(entry.st.st_ino)]
        var pending = Data()
        try run(args) { bytes in
            pending.append(bytes)
            while let newline = pending.firstIndex(of: 10) {
                if let count = Int(String(decoding: pending[..<newline], as: UTF8.self)) { progress(count) }
                pending.removeSubrange(...newline)
            }
        }
    }

    func cleanup(_ paths: [String], mode: String, progress: (Int) -> Void) throws -> [String: Any] {
        guard ["trash", "permanent", "contents", "emptyTrash"].contains(mode),
              mode != "emptyTrash" || paths.count == 1 else { throw Failure.mode }
        var ok: [String] = []
        var failed: [[String: String]] = []
        var processed = 0
        for path in paths {
            let base = processed
            do {
                let entry: Target
                if mode == "emptyTrash" {
                    let scan = try scope(path)
                    guard let volume = scan["volume"] as? String, let root = scan["root"] as? String,
                          root.utf8.elementsEqual(path.utf8) else { throw Failure.trash }
                    entry = try target(trashPath(volume), emptying: volume)
                } else {
                    entry = try target(path)
                }
                if mode == "trash" {
                    let url = URL(fileURLWithPath: entry.path, isDirectory: directory(entry.st))
                    // Finder's Trash API accepts a path. Recheck identity immediately before handing it over.
                    let current = try info(url.path)
                    guard current.st_dev == entry.st.st_dev, current.st_ino == entry.st.st_ino,
                          try Self.resolved(entry.parent).utf8.elementsEqual(entry.parent.utf8) else {
                        throw Failure.protected
                    }
                    try FileManager.default.trashItem(at: url, resultingItemURL: nil)
                } else {
                    if mode == "contents" && !cacheDirectory(entry) { throw Failure.cache }
                    try remove(entry, contents: mode != "permanent") { count in
                        if count > processed - base {
                            processed = base + count
                            progress(processed)
                        }
                    }
                }
                ok.append(path)
            } catch {
                failed.append(["path": path, "error": (error as? Failure)?.rawValue ?? "operation-failed"])
            }
            if mode == "trash" || (mode == "permanent" && processed == base) {
                processed += 1
                progress(processed)
            }
        }
        return ["ok": ok, "failed": failed]
    }
}
