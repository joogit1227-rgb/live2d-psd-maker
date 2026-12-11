import 'dart:convert';
import 'dart:typed_data';
import 'dart:ui' as ui;

import 'package:flutter/material.dart';
import 'package:flutter/services.dart';

import 'scene.dart';

const _canvasColor = Color(0xfff4f5f8);
const _fixture = 'assets/fixture/';
const _staticPlacement = bool.fromEnvironment('RIG_STATIC_PLACEMENT');

void main() => runApp(
  MaterialApp(
    debugShowCheckedModeBanner: false,
    theme: ThemeData(
      colorScheme: ColorScheme.fromSeed(seedColor: const Color(0xff244d91)),
      scaffoldBackgroundColor: const Color(0xffedf0f6),
    ),
    home: const Preview(),
  ),
);

class Preview extends StatefulWidget {
  const Preview({super.key});

  @override
  State<Preview> createState() => _PreviewState();
}

class _PreviewState extends State<Preview> {
  final _images = <String, ui.Image>{};
  late final Future<({Scene scene, List<Json> samples})> _fixtureData = _load();
  SceneInput? _input;
  bool _useMesh = true;

  Future<({Scene scene, List<Json> samples})> _load() async {
    final character =
        jsonDecode(await rootBundle.loadString('${_fixture}character.json'))
            as Json;
    requireSupportedFeatures(character);
    final vectors = _staticPlacement
        ? null
        : jsonDecode(await rootBundle.loadString('${_fixture}vectors.json'))
              as Json;
    if (vectors != null && vectors['characterId'] != character['id']) {
      throw const FormatException('Incorrect preview fixture');
    }
    final samples = vectors == null ? <Json>[] : objects(vectors['samples']);
    for (final asset in objects(character['assets'])) {
      final data = await rootBundle.load(_fixture + (asset['path'] as String));
      if (data.lengthInBytes != asset['byteLength']) {
        throw const FormatException('Incorrect texture length');
      }
      final codec = await ui.instantiateImageCodec(
        data.buffer.asUint8List(data.offsetInBytes, data.lengthInBytes),
      );
      try {
        final frame = await codec.getNextFrame();
        if (!mounted) {
          frame.image.dispose();
          throw StateError('Preview closed');
        }
        _images[asset['id'] as String] = frame.image;
      } finally {
        codec.dispose();
      }
    }
    return (scene: Scene(character), samples: samples);
  }

  @override
  void dispose() {
    for (final image in _images.values) {
      image.dispose();
    }
    super.dispose();
  }

  @override
  Widget build(BuildContext context) {
    return Scaffold(
      appBar: AppBar(
        title: const Text(_staticPlacement ? 'パーツの配置確認' : 'キャラクターの動き確認'),
      ),
      body: SafeArea(
        child: FutureBuilder(
          future: _fixtureData,
          builder: (context, snapshot) {
            if (snapshot.hasError) {
              return const Center(child: Text('プレビューの素材を読み込めませんでした。'));
            }
            final data = snapshot.data;
            if (data == null)
              return const Center(child: CircularProgressIndicator());
            final input =
                _input ??
                (data.samples.isEmpty
                    ? null
                    : SceneInput.fromJson(data.samples.first['input'] as Json));
            final frame = data.scene.evaluate(input);
            final canvas = data.scene.character['canvas'] as Json;
            return ListView(
              padding: const EdgeInsets.all(20),
              children: [
                Center(
                  child: ConstrainedBox(
                    constraints: const BoxConstraints(maxWidth: 512),
                    child: AspectRatio(
                      aspectRatio:
                          number(canvas['width']) / number(canvas['height']),
                      child: Semantics(
                        label: input == null ? '読み込んだパーツの配置' : '関節と表情のプレビュー',
                        child: ClipRRect(
                          borderRadius: BorderRadius.circular(12),
                          child: RepaintBoundary(
                            child: CustomPaint(
                              painter: RigPainter(
                                frame.draws,
                                _images,
                                number(canvas['width']),
                                number(canvas['height']),
                                useMesh: _useMesh,
                              ),
                              child: const SizedBox.expand(),
                            ),
                          ),
                        ),
                      ),
                    ),
                  ),
                ),
                const SizedBox(height: 20),
                if (input != null)
                  Card(
                    color: Colors.white,
                    margin: EdgeInsets.zero,
                    child: Padding(
                      padding: const EdgeInsets.fromLTRB(16, 16, 16, 8),
                      child: Column(
                        crossAxisAlignment: CrossAxisAlignment.start,
                        children: [
                          Text(
                            '姿勢を選ぶ',
                            style: Theme.of(context).textTheme.titleMedium,
                          ),
                          const SizedBox(height: 8),
                          Wrap(
                            spacing: 8,
                            children: [
                              for (final sample in data.samples)
                                _preset(sample, input),
                            ],
                          ),
                          const SizedBox(height: 12),
                          Text('関節の角度 ${input.rotationDeg.round()}°'),
                          Slider(
                            min: 0,
                            max: 90,
                            divisions: 90,
                            value: input.rotationDeg,
                            semanticFormatterCallback: (value) =>
                                '${value.round()}度',
                            onChanged: (value) => setState(() {
                              _input = SceneInput(
                                input.boneId,
                                value,
                                input.expressionId,
                                input.variantId,
                              );
                            }),
                          ),
                          SwitchListTile(
                            contentPadding: EdgeInsets.zero,
                            title: const Text('目を閉じる'),
                            value: input.variantId == 'closed',
                            onChanged: (value) => setState(() {
                              _input = SceneInput(
                                input.boneId,
                                input.rotationDeg,
                                input.expressionId,
                                value ? 'closed' : 'open',
                              );
                            }),
                          ),
                          SwitchListTile(
                            contentPadding: EdgeInsets.zero,
                            title: const Text('メッシュで変形する'),
                            value: _useMesh,
                            onChanged: (value) =>
                                setState(() => _useMesh = value),
                          ),
                        ],
                      ),
                    ),
                  ),
              ],
            );
          },
        ),
      ),
    );
  }

  Widget _preset(Json sample, SceneInput current) {
    final input = SceneInput.fromJson(sample['input'] as Json);
    return ChoiceChip(
      label: Text('${sample['timeMs']} ms'),
      selected:
          current.rotationDeg == input.rotationDeg &&
          current.variantId == input.variantId,
      onSelected: (_) => setState(() => _input = input),
    );
  }
}

class RigPainter extends CustomPainter {
  RigPainter(
    this.draws,
    this.images,
    this.width,
    this.height, {
    required this.useMesh,
  });

  final List<PartDraw> draws;
  final Map<String, ui.Image> images;
  final double width;
  final double height;
  final bool useMesh;
  static final _identity = Float64List(16)
    ..[0] = 1
    ..[5] = 1
    ..[10] = 1
    ..[15] = 1;

  @override
  void paint(Canvas canvas, Size size) {
    canvas.drawColor(_canvasColor, BlendMode.src);
    canvas.save();
    canvas.scale(size.width / width, size.height / height);
    for (final part in draws) {
      final image = images[part.assetId]!;
      final mesh = useMesh ? part.mesh : null;
      if (mesh == null) {
        canvas.save();
        canvas.translate(part.pose.x, part.pose.y);
        canvas.rotate(part.pose.angle);
        canvas.scale(part.scaleX, part.scaleY);
        canvas.drawImage(
          image,
          Offset.zero,
          Paint()
            ..color = Color.fromRGBO(255, 255, 255, part.opacity)
            ..filterQuality = FilterQuality.none,
        );
        canvas.restore();
        continue;
      }
      if (part.opacity < 1) {
        canvas.saveLayer(
          null,
          Paint()..color = Color.fromRGBO(255, 255, 255, part.opacity),
        );
      }
      final shader = ui.ImageShader(
        image,
        TileMode.clamp,
        TileMode.clamp,
        _identity,
        filterQuality: FilterQuality.none,
      );
      canvas.drawVertices(
        ui.Vertices(
          ui.VertexMode.triangles,
          mesh.positions.map((point) => Offset(point.x, point.y)).toList(),
          textureCoordinates: mesh.uvs
              .map((uv) => Offset(uv.x * image.width, uv.y * image.height))
              .toList(),
          indices: mesh.indices,
        ),
        BlendMode.srcOver,
        Paint()..shader = shader,
      );
      shader.dispose();
      if (part.opacity < 1) canvas.restore();
    }
    canvas.restore();
  }

  @override
  bool shouldRepaint(RigPainter oldDelegate) =>
      !identical(draws, oldDelegate.draws) || useMesh != oldDelegate.useMesh;
}
