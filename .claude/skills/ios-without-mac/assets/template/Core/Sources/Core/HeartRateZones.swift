import Foundation

/// Example of logic that belongs in Core: pure, deterministic, testable on Linux in seconds.
/// Heart-rate-reserve (Karvonen) zones: intensity = (bpm - resting) / (max - resting).
public struct HeartRateZones: Sendable, Equatable {
    public let maxHeartRate: Double
    public let restingHeartRate: Double

    public init(maxHeartRate: Double, restingHeartRate: Double) {
        self.maxHeartRate = maxHeartRate
        self.restingHeartRate = restingHeartRate
    }

    /// Fraction of heart-rate reserve in use (can be <0 or >1 for out-of-range input).
    public func intensity(for bpm: Double) -> Double {
        let reserve = maxHeartRate - restingHeartRate
        guard reserve > 0 else { return 0 }
        return (bpm - restingHeartRate) / reserve
    }

    /// Zone 1–5, or 0 below zone 1 (under 50 % of reserve).
    public func zone(for bpm: Double) -> Int {
        let fraction = intensity(for: bpm)
        switch fraction {
        case ..<0.5: return 0
        case ..<0.6: return 1
        case ..<0.7: return 2
        case ..<0.8: return 3
        case ..<0.9: return 4
        default: return 5
        }
    }
}
