import AppKit
import UsageBarCore

@MainActor
enum MenuBarIconRenderer {
    /// Renders a crisp dual vertical fuel-gauge icon (left = ChatGPT, right = Antigravity).
    static func image(
        chatgpt: ProviderState,
        antigravity: ProviderState,
        iconOnly: Bool
    ) -> NSImage {
        let width: CGFloat = iconOnly ? 22 : 14
        let height: CGFloat = 15
        let size = NSSize(width: width, height: height)

        let image = NSImage(size: size, flipped: false) { rect in
            let barWidth: CGFloat = iconOnly ? 7.0 : 4.5
            let spacing: CGFloat = iconOnly ? 4.0 : 2.5
            let barHeight: CGFloat = 12.0
            let totalWidth = barWidth * 2 + spacing
            let originX = ((rect.width - totalWidth) / 2).rounded(.down)
            let originY = ((rect.height - barHeight) / 2).rounded(.down)

            drawMeter(
                in: NSRect(x: originX, y: originY, width: barWidth, height: barHeight),
                state: chatgpt
            )
            drawMeter(
                in: NSRect(x: originX + barWidth + spacing, y: originY, width: barWidth, height: barHeight),
                state: antigravity
            )
            return true
        }
        image.isTemplate = false
        return image
    }

    private static func drawMeter(in rect: NSRect, state: ProviderState) {
        let radius = rect.width / 2
        let trackPath = NSBezierPath(roundedRect: rect, xRadius: radius, yRadius: radius)
        NSColor.labelColor.withAlphaComponent(0.22).setFill()
        trackPath.fill()

        guard let pct = state.headlineRemainingPercent else {
            // Subtle outline when loading or unavailable.
            trackPath.lineWidth = 0.8
            NSColor.labelColor.withAlphaComponent(0.45).setStroke()
            trackPath.stroke()
            return
        }

        let fraction = max(0.08, min(1.0, CGFloat(pct) / 100.0))
        let fillHeight = (rect.height * fraction).rounded(.toNearestOrAwayFromZero)
        let fillRect = NSRect(x: rect.minX, y: rect.minY, width: rect.width, height: fillHeight)
        let fillPath = NSBezierPath(roundedRect: fillRect, xRadius: radius, yRadius: radius)
        color(for: state.health).setFill()
        fillPath.fill()
    }

    static func color(for health: HealthLevel) -> NSColor {
        switch health {
        case .healthy: return .systemGreen
        case .warning: return .systemOrange
        case .critical: return .systemRed
        case .unknown: return .secondaryLabelColor
        }
    }
}
