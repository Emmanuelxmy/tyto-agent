import AVFoundation
import CoreHaptics
import ExpoModulesCore

struct HapticEventSpec: Record {
  @Field var kind: String = "transient" // "transient" | "continuous"
  @Field var time: Double = 0           // seconds from pattern start
  @Field var duration: Double?          // seconds, continuous only
  @Field var intensity: Double = 0.6    // 0...1
  @Field var sharpness: Double = 0.6    // 0...1
}

public class TytoHapticsModule: Module {
  private let haptics = HapticPlayer()

  public func definition() -> ModuleDefinition {
    Name("TytoHaptics")

    Function("isSupported") { () -> Bool in
      return HapticPlayer.isSupported
    }

    Function("enableHapticsDuringRecording") { () -> Bool in
      return HapticPlayer.allowDuringRecording()
    }

    // Runs on the player's own queue, so it lines up behind any earlier cancel().
    AsyncFunction("playPattern") { (events: [HapticEventSpec]) -> Bool in
      return self.haptics.play(events)
    }
    .runOnQueue(haptics.queue)

    Function("cancel") { () in
      self.haptics.cancel()
    }

    OnAppEntersBackground {
      self.haptics.shutDown()
    }

    OnDestroy {
      self.haptics.shutDown()
    }
  }
}

/// Owns the engine and the current player. Both are only touched on `queue`.
private final class HapticPlayer {
  // Tyto's cues are short. The limits only stop a bad call from buzzing on and on.
  private static let maxEvents = 64
  private static let maxSeconds = 10.0

  let queue = DispatchQueue(label: "tyto.haptics", qos: .userInteractive)
  private var engine: CHHapticEngine?
  private var player: CHHapticPatternPlayer?

  static var isSupported: Bool {
    return CHHapticEngine.capabilitiesForHardware().supportsHaptics
  }

  /// iOS mutes haptics while the microphone records unless the session allows them.
  /// This sets that one flag and leaves the category and activation alone.
  static func allowDuringRecording() -> Bool {
    do {
      try AVAudioSession.sharedInstance().setAllowHapticsAndSystemSoundsDuringRecording(true)
      return true
    } catch {
      return false
    }
  }

  /// Call on `queue` only.
  func play(_ specs: [HapticEventSpec]) -> Bool {
    dispatchPrecondition(condition: .onQueue(queue))
    guard Self.isSupported else { return false }
    let events = specs.prefix(Self.maxEvents).map(Self.event)
    if events.isEmpty { return true }

    // The speech recognizer resets the session category, so set the flag every time.
    // A refusal is not fatal: the pattern still plays when nothing is recording.
    _ = Self.allowDuringRecording()

    do {
      let pattern = try CHHapticPattern(events: events, parameters: [])
      do {
        try start(pattern)
      } catch {
        // The engine can be left unusable by an interruption or a media reset.
        discardEngine()
        try start(pattern)
      }
      return true
    } catch {
      discardEngine()
      return false
    }
  }

  /// Returns at once. The serial queue keeps it ahead of any later play().
  func cancel() {
    queue.async { self.stopPlayer() }
  }

  func shutDown() {
    queue.async { self.discardEngine() }
  }

  private func start(_ pattern: CHHapticPattern) throws {
    stopPlayer()
    let engine = try self.engine ?? makeEngine()
    // Needed after auto shutdown, backgrounding or an interruption. Harmless if running.
    try engine.start()
    let player = try engine.makePlayer(with: pattern)
    try player.start(atTime: CHHapticTimeImmediate)
    self.player = player
  }

  private func makeEngine() throws -> CHHapticEngine {
    let created = try CHHapticEngine()
    // No audio events, so the engine does not compete with VoiceOver or Tyto's voice.
    created.playsHapticsOnly = true
    created.isAutoShutdownEnabled = true
    // After a media services reset the engine and its players are stale. This arrives
    // on another thread, and must not throw away a newer engine.
    created.resetHandler = { [weak self, weak created] in
      self?.queue.async {
        guard let self = self, let created = created, self.engine === created else { return }
        self.discardEngine()
      }
    }
    engine = created
    return created
  }

  private func stopPlayer() {
    try? player?.stop(atTime: CHHapticTimeImmediate)
    player = nil
  }

  private func discardEngine() {
    stopPlayer()
    engine?.stop(completionHandler: nil)
    engine = nil
  }

  private static func event(_ spec: HapticEventSpec) -> CHHapticEvent {
    let parameters = [
      CHHapticEventParameter(parameterID: .hapticIntensity, value: Float(clamp(spec.intensity, 0, 1))),
      CHHapticEventParameter(parameterID: .hapticSharpness, value: Float(clamp(spec.sharpness, 0, 1))),
    ]
    let time = clamp(spec.time, 0, maxSeconds)
    guard spec.kind == "continuous" else {
      return CHHapticEvent(eventType: .hapticTransient, parameters: parameters, relativeTime: time)
    }
    let duration = clamp(spec.duration ?? 0.05, 0, min(1, maxSeconds - time))
    return CHHapticEvent(eventType: .hapticContinuous, parameters: parameters, relativeTime: time, duration: duration)
  }

  /// NaN and infinity become the lower bound.
  private static func clamp(_ value: Double, _ low: Double, _ high: Double) -> Double {
    guard value.isFinite else { return low }
    return min(high, max(low, value))
  }
}
