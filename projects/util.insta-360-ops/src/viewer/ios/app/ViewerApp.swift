import Combine
import SwiftUI
import UniformTypeIdentifiers

@main
struct ViewerApp: App {
    var body: some Scene {
        WindowGroup { Browser().preferredColorScheme(.dark) }
    }
}

private struct Browser: View {
    @Environment(\.scenePhase) private var phase
    @State private var controller: GamepadMonitor?
    @State private var adjustments = PassthroughSubject<MediaView.Adjustment, Never>()
    @State private var pickingFiles = false
    @State private var pickingFolder = false
    @State private var selection: Selection?
    @State private var items: [URL] = []
    @State private var current: Int?
    @State private var filmstrip = false
    @State private var controls = true
    @State private var browsing: Int?
    @FocusState private var viewerFocused: Bool
    @State private var loading = false
    @State private var scan: Task<Void, Never>?
    @State private var problem: String?

    var body: some View {
        ZStack {
            if items.isEmpty {
                welcome
            } else if items.count > 1 {
                // Preserve the grid's scroll position when closing the viewer.
                gallery.opacity(current == nil ? 1 : 0).allowsHitTesting(current == nil).accessibilityHidden(current != nil)
            }
            if let current, items.indices.contains(current) {
                VStack(spacing: 0) {
                    MediaView(url: items[current], adjustments: adjustments, visibility: $controls,
                              previous: current > 0 ? { self.current = current - 1 } : nil,
                              next: current + 1 < items.count ? { self.current = current + 1 } : nil,
                              close: {
                                  self.current = nil
                                  if items.count == 1 { clear() }
                              })
                        .id(items[current])
                        .overlay {
                            if let browsing, items.indices.contains(browsing) {
                                ZStack {
                                    Color.black.ignoresSafeArea()
                                    MediaTile(url: items[browsing], compact: true, showBadge: false)
                                        .aspectRatio(1.7, contentMode: .fit)
                                    if controls {
                                        VStack {
                                            Spacer()
                                            Text("\(browsing + 1) / \(items.count)  ·  \(items[browsing].lastPathComponent)")
                                                .font(.caption.monospacedDigit()).lineLimit(1).truncationMode(.middle)
                                                .padding(8).background(.regularMaterial, in: Capsule())
                                        }.padding(8)
                                    }
                                }
                            }
                        }
                    if filmstrip && controls { strip(selection: browsing ?? current) }
                }
                .focusable()
                .focused($viewerFocused)
                .onAppear { viewerFocused = true }
                .onKeyPress(keys: ["x", "v"], phases: .down) { press in
                    guard press.modifiers.isEmpty else { return .ignored }
                    if press.key == "x" { controls.toggle() } else { toggleFilmstrip() }
                    return .handled
                }
            }
            if loading {
                ProgressView("Reading files…").padding(24).background(.regularMaterial, in: RoundedRectangle(cornerRadius: 20))
            }
        }
        .fileImporter(isPresented: $pickingFolder, allowedContentTypes: [.folder],
                      allowsMultipleSelection: false, onCompletion: picked)
        .fileImporter(isPresented: $pickingFiles, allowedContentTypes: MediaFiles.types,
                      allowsMultipleSelection: true, onCompletion: picked)
        .onChange(of: phase, initial: true) { _, state in
            controller?.stop()
            controller = nil
            guard state == .active else { return }
            // Keep the repeat timer alive while the selected MediaView is replaced.
            controller = GamepadMonitor(active: {
                current != nil && !pickingFiles && !pickingFolder && !loading && problem == nil
            }) { event in
                switch event.action {
                case .browse(let step):
                    if let index = current, items.indices.contains(index + step) { current = index + step }
                case .scan(let step):
                    if let index = browsing ?? current, items.indices.contains(index + step) {
                        browsing = index + step
                    }
                case .endBrowse:
                    if let index = browsing, items.indices.contains(index) { current = index }
                    browsing = nil
                case .toggleControls: controls.toggle()
                case .togglePlayback: adjustments.send(.togglePlayback)
                case .seek(let seconds): adjustments.send(.seek(seconds))
                case .toggleFilmstrip: toggleFilmstrip()
                case .resetView: adjustments.send(.reset)
                case .endSlide: adjustments.send(.endSlide)
                case .projection(let step): adjustments.send(.view(event.look, event.zoom, event.roll, step, 0))
                case .prepareJog: adjustments.send(.prepareJog)
                case .endJog: adjustments.send(.endJog)
                case .none:
                    if event.jog != 0 { adjustments.send(.jog(Double(event.jog))) }
                    if event.look != .zero || event.zoom != 0 || event.roll != 0 || event.slide != 0 {
                        adjustments.send(.view(event.look, event.zoom, event.roll, 0, event.slide))
                    }
                }
            }
        }
        .onDisappear {
            controller?.stop()
            controller = nil
        }
        .onOpenURL { open([$0]) }
        .alert("Couldn’t open media", isPresented: Binding(get: { problem != nil }, set: { if !$0 { problem = nil } })) {
            Button("OK") { problem = nil }
        } message: { Text(problem ?? "") }
    }

    private var welcome: some View {
        GeometryReader { geometry in
            ScrollView {
                VStack(spacing: 36) {
                    VStack(spacing: 12) {
                        Image(systemName: "globe.asia.australia.fill")
                            .font(.system(size: 68, weight: .thin))
                            .foregroundStyle(.linearGradient(colors: [.cyan, .blue], startPoint: .top, endPoint: .bottom))
                            .accessibilityHidden(true)
                        Text("Insta360 Viewer").font(.largeTitle.bold()).multilineTextAlignment(.center)
                        Text("Explore photos and videos right where they are.")
                            .foregroundStyle(.secondary).multilineTextAlignment(.center)
                    }
                    VStack(spacing: 12) {
                        Button { pickingFolder = true } label: {
                            Label("Browse Folder", systemImage: "folder").frame(maxWidth: .infinity)
                        }.buttonStyle(.borderedProminent)
                        Button { pickingFiles = true } label: {
                            Label("Open Files", systemImage: "doc.on.doc").frame(maxWidth: .infinity)
                        }.buttonStyle(.bordered)
                        Label("For an SD card, choose its DCIM or Camera01 folder in Files.", systemImage: "sdcard")
                            .foregroundStyle(.secondary).font(.footnote).padding(.top, 8)
                    }
                    .controlSize(.large).buttonBorderShape(.capsule).font(.headline)
                }
                .frame(maxWidth: 340).padding(24)
                .frame(maxWidth: .infinity, minHeight: geometry.size.height)
            }
        }
        .background(RadialGradient(colors: [Color.blue.opacity(0.15), .black], center: .init(x: 0.5, y: 0.3),
                                   startRadius: 0, endRadius: 390).ignoresSafeArea())
    }

    private func toggleFilmstrip() {
        filmstrip = !controls || !filmstrip
        controls = true
    }

    private func strip(selection: Int) -> some View {
        ScrollViewReader { scroll in
            ScrollView(.horizontal, showsIndicators: false) {
                LazyHStack(spacing: 10) {
                    ForEach(items.indices, id: \.self) { index in
                        Button { current = index } label: {
                            MediaTile(url: items[index], compact: true)
                                .frame(width: 102)
                                .overlay {
                                    if index == selection {
                                        RoundedRectangle(cornerRadius: 12).strokeBorder(.tint, lineWidth: 3)
                                    }
                                }
                        }
                        .buttonStyle(.plain)
                        .accessibilityLabel(items[index].lastPathComponent)
                        .accessibilityAddTraits(index == selection ? .isSelected : [])
                        .id(index)
                    }
                }.padding(.horizontal, 12)
            }
            .frame(height: 76)
            .background(.regularMaterial)
            .onChange(of: selection, initial: true) { _, index in scroll.scrollTo(index, anchor: .center) }
        }
    }

    private var gallery: some View {
        NavigationStack {
            ScrollView {
                LazyVGrid(columns: [GridItem(.adaptive(minimum: 146, maximum: 264), spacing: 12)], spacing: 20) {
                    ForEach(items.indices, id: \.self) { index in
                        Button { current = index } label: { MediaTile(url: items[index]) }
                            .buttonStyle(.plain)
                    }
                }.padding()
            }
            .navigationTitle(selection?.urls.count == 1 ? selection?.urls.first?.lastPathComponent ?? "Media" : "Selection")
            .toolbar {
                ToolbarItem(placement: .topBarLeading) { Button("Close", action: clear) }
                ToolbarItem(placement: .topBarTrailing) {
                    Menu {
                        Button("Browse Folder", systemImage: "folder") { pickingFolder = true }
                        Button("Open Files", systemImage: "doc.on.doc") { pickingFiles = true }
                    } label: { Label("Open", systemImage: "folder.badge.plus") }
                }
            }
        }
    }

    private func picked(_ result: Result<[URL], Error>) {
        do { open(try result.get()) }
        catch { problem = error.localizedDescription }
    }

    private func clear() {
        scan?.cancel()
        selection = nil
        items = []
        current = nil
        browsing = nil
        controls = true
        loading = false
    }

    private func open(_ urls: [URL]) {
        guard !urls.isEmpty else { return }
        scan?.cancel()
        let grant = Selection(urls)
        loading = true
        scan = Task {
            defer { if !Task.isCancelled { loading = false } }
            do {
                let worker = Task.detached(priority: .userInitiated) { try MediaFiles.scan(grant) }
                let media = try await withTaskCancellationHandler {
                    try await worker.value
                } onCancel: { worker.cancel() }
                try Task.checkCancellation()
                guard !media.isEmpty else {
                    problem = "Choose a folder with Insta360 files, photos or movies."
                    return
                }
                selection = grant
                browsing = nil
                controls = true
                items = media
                current = media.count == 1 ? 0 : nil
            } catch {
                if !Task.isCancelled { problem = error.localizedDescription }
            }
        }
    }
}
