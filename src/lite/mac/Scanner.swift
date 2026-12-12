import Foundation

// Reads are serialized. Cancellation can interrupt a blocked read from the main thread.
// The lock protects the stream reference shared with the cancellation handler.
final class Scanner: @unchecked Sendable {
    private let lock = NSLock()
    private var active: (id: Int, process: Process, output: FileHandle)?
    private enum Failure: Error { case inactive, failed }

    func begin(_ id: Int, path: String, files: FileOperations) throws -> [String: Any] {
        cancel()
        let scope = try files.scope(path)
        guard let root = scope["root"] as? String, let volume = scope["volume"] as? String else {
            throw Failure.failed
        }
        let process = Process()
        let pipe = Pipe()
        process.executableURL = files.helper
        process.arguments = [root, volume == "/" ? "" : volume + "/.Trashes"]
        process.standardOutput = pipe
        process.standardError = FileHandle.nullDevice
        try process.run()
        lock.lock()
        active = (id, process, pipe.fileHandleForReading)
        lock.unlock()
        return scope
    }

    func next(_ id: Int) throws -> String {
        lock.lock()
        let current = active
        lock.unlock()
        guard let stream = current, stream.id == id else { throw Failure.inactive }
        if let bytes = try stream.output.read(upToCount: 256 * 1024), !bytes.isEmpty {
            return bytes.base64EncodedString()
        }
        stream.process.waitUntilExit()
        lock.lock()
        if active?.id == id { active = nil }
        lock.unlock()
        guard stream.process.terminationReason == .exit, stream.process.terminationStatus == 0 else {
            throw Failure.failed
        }
        return ""
    }

    func cancel(_ id: Int? = nil) {
        lock.lock()
        let current = active
        if id == nil || current?.id == id { active = nil }
        lock.unlock()
        guard let stream = current, id == nil || id == stream.id else { return }
        if stream.process.isRunning { stream.process.terminate() }
    }

    deinit { cancel() }
}
