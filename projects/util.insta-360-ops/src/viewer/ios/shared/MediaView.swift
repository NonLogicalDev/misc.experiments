import AVFoundation
import Combine
import SwiftUI

private struct Surface: UIViewRepresentable {
    let viewport: Viewport
    func makeUIView(context: Context) -> Viewport { viewport }
    func updateUIView(_ view: Viewport, context: Context) {}
}

private final class MovieSurface: UIView {
    override class var layerClass: AnyClass { AVPlayerLayer.self }
}

private struct FlatMovie: UIViewRepresentable {
    let player: AVPlayer
    func makeUIView(context: Context) -> MovieSurface { MovieSurface() }
    func updateUIView(_ view: MovieSurface, context: Context) { (view.layer as? AVPlayerLayer)?.player = player }
}

struct MediaView: View {
    let url: URL
    enum Adjustment {
        case view(SIMD2<Float>, Float, Float, Int, Float)
        case reset, endSlide
        case togglePlayback
        case seek(Int)
        case jog(Double), endJog, prepareJog
    }
    var adjustments = PassthroughSubject<Adjustment, Never>()
    // Viewer shares visibility with its filmstrip. Files previews own it locally.
    var visibility: Binding<Bool>?
    @State private var localControls = true
    private var controls: Binding<Bool> { visibility ?? $localControls }
    var preview = false
    var previous: (() -> Void)?
    var next: (() -> Void)?
    var close: (() -> Void)?
    @StateObject private var playback = Playback()
    @State private var dragging = false
    @Environment(\.scenePhase) private var phase

    var body: some View {
        ZStack {
            Color.black.ignoresSafeArea()
            if let view = playback.viewport {
                Surface(viewport: view).id(ObjectIdentifier(view)).ignoresSafeArea()
            } else if let image = playback.still {
                Image(decorative: image, scale: 1).resizable().scaledToFit().onTapGesture { controls.wrappedValue.toggle() }
            } else if let player = playback.flatPlayer {
                FlatMovie(player: player).onTapGesture { controls.wrappedValue.toggle() }
            } else if playback.message == nil {
                ProgressView().tint(.white)
            }
            if controls.wrappedValue || (playback.message != nil && playback.viewport == nil && playback.still == nil && playback.flatPlayer == nil) {
                VStack(spacing: 10) {
                    if let close {
                        HStack(spacing: 4) {
                            Button("Close", systemImage: "xmark", action: close)
                            Text(url.lastPathComponent).font(.subheadline.weight(.medium))
                                .lineLimit(1).truncationMode(.middle).frame(maxWidth: .infinity)
                            if previous != nil || next != nil {
                                Button("Previous", systemImage: "chevron.left") { previous?() }.disabled(previous == nil)
                                Button("Next", systemImage: "chevron.right") { next?() }.disabled(next == nil)
                            }
                        }
                        .padding(.horizontal, 6).background(.ultraThinMaterial, in: Capsule())
                    }
                    Spacer(minLength: 0)
                    if let message = playback.message {
                        Text(message).font(.callout).multilineTextAlignment(.center).padding(12)
                            .background(.regularMaterial, in: RoundedRectangle(cornerRadius: 14))
                    }
                    if playback.viewport != nil || playback.duration > 0 {
                        VStack(spacing: 0) {
                            if playback.viewport != nil {
                                HStack(spacing: 8) {
                                    Picker("Projection", selection: $playback.overview) {
                                        Text("Look Around").tag(false)
                                        Text("Panorama").tag(true)
                                    }.pickerStyle(.segmented).labelStyle(.titleOnly)
                                    Button("Recenter", systemImage: "scope") {
                                        resetView()
                                    }
                                }
                            }
                            if playback.duration > 0 { transport }
                        }
                        .padding(.horizontal, 12).padding(.vertical, 5)
                        .background(.regularMaterial, in: RoundedRectangle(cornerRadius: 22))
                        .frame(maxWidth: 560)
                    }
                }
                .labelStyle(.iconOnly).buttonStyle(TransportButton()).padding(12)
            }
        }
        .preferredColorScheme(.dark)
        .task {
            let visible = controls
            playback.onTap = { visible.wrappedValue.toggle() }
            await playback.open(url, preview: preview)
        }
        .onReceive(adjustments) { delta in
            switch delta {
            case .reset: resetView()
            case .endSlide: playback.viewport?.endSlide()
            case let .view(look, zoom, roll, projection, slide):
                if projection != 0 { playback.overview = false }
                playback.viewport?.control(look: look, zoom: zoom, roll: roll, projection: projection, slide: slide)
            case .togglePlayback:
                if !dragging { playback.toggle() }
            case .jog(let delta):
                if !dragging { playback.jog(by: delta) }
            case .prepareJog: playback.prepareJog()
            case .endJog:
                if !dragging { playback.endJog() }
            case .seek(let seconds):
                guard !dragging, playback.duration > 0 else { return }
                if playback.jogPosition != nil { playback.jog(by: Double(seconds)) }
                else { playback.seek(playback.position + Double(seconds), play: playback.playing) }
            }
        }
        .onDisappear { playback.pause() }
        .onChange(of: phase) { _, state in if state != .active { playback.pause() } }
    }

    private func resetView() {
        playback.overview = false
        playback.viewport?.reset()
    }

    private var transport: some View {
        let playing = playback.jogResume ?? playback.playing
        return HStack(spacing: 8) {
            Button(playing ? "Pause" : "Play", systemImage: playing ? "pause.fill" : "play.fill") {
                playback.toggle()
            }
            Text(clock(playback.jogPosition ?? playback.position))
            Slider(value: Binding(get: { playback.jogPosition ?? playback.position }, set: {
                playback.movePlayhead(to: $0, dragging: true)
            }), in: 0...playback.duration, onEditingChanged: { editing in
                dragging = editing
                if !editing { playback.endJog() }
            }).tint(.white).accessibilityLabel("Position")
            Text(clock(playback.duration)).foregroundStyle(.secondary)
        }.font(.caption.monospacedDigit())
    }

    private func clock(_ seconds: Double) -> String {
        String(format: "%d:%02d", Int(seconds) / 60, Int(seconds) % 60)
    }
}

private struct TransportButton: ButtonStyle {
    @Environment(\.isEnabled) private var enabled
    func makeBody(configuration: Configuration) -> some View {
        configuration.label.font(.body.weight(.medium)).frame(width: 44, height: 44)
            .contentShape(Rectangle()).opacity(!enabled ? 0.25 : configuration.isPressed ? 0.5 : 1)
    }
}
