import Darwin
import Foundation

// Compile with FileOperations.swift and Scanner.swift and pass mac-walker as the only argument.
@main
struct FileOperationsTests {
    static func check(_ condition: Bool, _ message: String) {
        if !condition { fatalError(message) }
    }

    static func checkScan(_ root: String, files: FileOperations) throws {
        let scanner = Scanner()
        let scope = try scanner.begin(1, path: root, files: files)
        check(scope["root"] as? String == root, "Unexpected scan root")
        var output = Data()
        while true {
            let block = try scanner.next(1)
            if block.isEmpty { break }
            guard let bytes = Data(base64Encoded: block) else { fatalError("Invalid scan block") }
            output.append(bytes)
        }
        // Pipe reads may split a JSON line. The metadata fallback can report zero bulk entries.
        let lines: [Data] = output.split(separator: 10)
        let rows = try lines.map { try JSONSerialization.jsonObject(with: $0) as? [Any] }
        guard rows.count == 2, let file = rows[0], (9...10).contains(file.count),
              let end = rows[1], end.count == 2 else { fatalError("Expected one scanned file and a completion record") }
        check(file[0] as? Int == 0 && file[1] as? Int == 0 && file[2] as? Int == 0, "Expected a regular file at the root")
        check(file[3] as? String == "safe" && file[4] as? Int == 7, "Wrong scanned file or size")
        check(end[0] as? String == "done" && (end[1] as? Int ?? -1) >= 0, "Invalid completion record")
        print("macOS Lite native scan passed")
    }

    static func main() throws {
        guard CommandLine.arguments.count == 2 else { fatalError("Expected path to mac-walker") }
        let helper = URL(fileURLWithPath: CommandLine.arguments[1])
        let fm = FileManager.default
        let temporary = fm.temporaryDirectory.appendingPathComponent("dustmap-" + UUID().uuidString)
        try fm.createDirectory(at: temporary, withIntermediateDirectories: false)
        defer { try? fm.removeItem(at: temporary) }
        guard let raw = realpath(temporary.path, nil) else { fatalError("Cannot resolve test directory") }
        let base = String(cString: raw)
        free(raw)
        let home = base + "/profile"
        let temp = base + "/temp"
        let folder = temp + "/folder"
        let nested = folder + "/nested"
        let keep = temp + "/keep"
        let guarded = temp + "/.tRaShEs"
        let trash = home + "/.Trash"
        for path in [home, temp, folder, nested, keep, guarded, trash] {
            try fm.createDirectory(atPath: path, withIntermediateDirectories: false)
        }
        func write(_ name: String) throws {
            try Data("fixture".utf8).write(to: URL(fileURLWithPath: name))
        }
        try write(keep + "/safe")
        try write(nested + "/a")
        try write(folder + "/b")
        try fm.createSymbolicLink(atPath: folder + "/link", withDestinationPath: keep)
        try fm.createSymbolicLink(atPath: temp + "/alias", withDestinationPath: keep)

        let ops = FileOperations(helper: helper, home: home, temp: temp)
        let drives = try ops.drives()
        check(drives.contains { $0["root"] as? String == "/" }, "Startup volume is missing")
        let scope = try ops.scope(temp + "/alias")
        check(scope["root"] as? String == keep, "A selected root should be resolved once")
        check(scope["isVolume"] as? Bool == false, "A folder is not a volume")
        check(scope["cacheRoots"] as? [String] == [home + "/Library/Caches", home + "/.cache", temp], "Cache roots")
        check((scope["total"] as? Double ?? 0) > 0, "Expected volume size")
        check(JSONSerialization.isValidJSONObject(scope), "Scope must be bridge-safe")
        check(JSONSerialization.isValidJSONObject(drives), "Drives must be bridge-safe")
        try checkScan(keep, files: ops)

        var counts: [Int] = []
        func run(_ paths: [String], _ mode: String, expecting success: [String]) throws {
            counts = []
            let response = try ops.cleanup(paths, mode: mode) { counts.append($0) }
            check(response["ok"] as? [String] == success, "Unexpected \(mode) result")
            let skipped = response["failed"] as? [[String: String]]
            check(skipped?.compactMap { $0["path"] } == paths.filter { !success.contains($0) }, "Skipped paths")
            check(JSONSerialization.isValidJSONObject(response), "Response must be bridge-safe")
            check(counts == counts.sorted() && Set(counts).count == counts.count, "Progress must increase")
        }

        // All mutation requests use only this fixture. Never invoke the system Trash service.
        try run([temp, home, trash, guarded, temp + "/alias/safe", temp + "/../temp/keep"], "permanent", expecting: [])
        try run([temp + "/alias", keep + "/safe"], "contents", expecting: [])
        try run([folder], "contents", expecting: [folder])
        check(counts.last == 4, "Two files, a directory and a link should count once each")
        check(try fm.contentsOfDirectory(atPath: folder).isEmpty, "Contents must preserve the root")
        try run([folder, temp + "/alias"], "permanent", expecting: [folder, temp + "/alias"])
        check(counts == [1, 2], "Progress must accumulate across helper processes")
        check(!fm.fileExists(atPath: folder), "Permanent deletion should remove the folder")
        check(fm.fileExists(atPath: keep + "/safe"), "Never traverse a symlink")
        let missing = FileOperations(helper: temporary.appendingPathComponent("missing"), home: home, temp: temp)
        let refused = try missing.cleanup([keep], mode: "permanent") { _ in }
        check((refused["failed"] as? [[String: String]])?.count == 1, "A missing helper must fail closed")
        check(fm.fileExists(atPath: keep + "/safe"), "No fallback to unpinned removal")

        // Only allow this test to empty the synthetic profile's Trash on the startup disk.
        let profile = try ops.scope(home)
        guard profile["volume"] as? String == "/", profile["trashPath"] as? String == trash else {
            fatalError("Trash fixture must be on the startup disk")
        }
        try write(trash + "/discard")
        try fm.createSymbolicLink(atPath: trash + "/link", withDestinationPath: keep)
        try run([home], "emptyTrash", expecting: [home])
        check(try fm.contentsOfDirectory(atPath: trash).isEmpty, "Keep the Trash directory")
        try fm.removeItem(atPath: trash)
        try fm.createSymbolicLink(atPath: trash, withDestinationPath: keep)
        try run([home], "emptyTrash", expecting: [])
        check(fm.fileExists(atPath: keep + "/safe"), "Refuse a substituted Trash directory")
        print("macOS Lite file operation tests passed")
    }
}
