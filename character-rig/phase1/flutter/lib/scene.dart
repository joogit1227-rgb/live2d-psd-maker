import 'dart:math' as math;

typedef Json = Map<String, dynamic>;
typedef Point = ({double x, double y});

List<Json> objects(dynamic value) => (value as List).cast<Json>();
double number(dynamic value) => (value as num).toDouble();

void requireSupportedFeatures(Json character) {
  const supported = {
    'parts',
    'bones',
    'meshes',
    'expressions',
    'partTransforms',
    'rigidFk',
  };
  if (character['schemaVersion'] != 1 ||
      character['requiredFeatures'] is! List ||
      (character['requiredFeatures'] as List).any(
        (value) => !supported.contains(value),
      )) {
    throw const FormatException('Unsupported character features');
  }
}

class Pose {
  const Pose(this.x, this.y, this.angle);
  final double x;
  final double y;
  final double angle;

  Point map(double px, double py) {
    final c = math.cos(angle);
    final s = math.sin(angle);
    return (x: x + c * px - s * py, y: y + s * px + c * py);
  }

  Point inverse(double px, double py) => Pose(0, 0, -angle).map(px - x, py - y);
}

class SceneInput {
  const SceneInput(
    this.boneId,
    this.rotationDeg, [
    this.expressionId,
    this.variantId,
  ]);
  SceneInput.fromJson(Json json)
    : this(
        json['boneId'] as String,
        number(json['rotationDeg']),
        json['expressionId'] as String?,
        json['variantId'] as String?,
      );

  final String boneId;
  final double rotationDeg;
  final String? expressionId;
  final String? variantId;
}

typedef MeshDraw = ({
  List<Point> positions,
  List<Point> uvs,
  List<int> indices,
});
typedef PartDraw = ({
  String id,
  String assetId,
  double opacity,
  Pose pose,
  double scaleX,
  double scaleY,
  MeshDraw? mesh,
});

class Scene {
  Scene(this.character) {
    requireSupportedFeatures(character);
    rigidFk = (character['requiredFeatures'] as List).contains('rigidFk');
    for (final bone in objects(character['bones'])) {
      final id = bone['id'] as String;
      final validLength =
          bone['length'] is num &&
          number(bone['length']).isFinite &&
          number(bone['length']) > 0;
      if (_bones.containsKey(id) ||
          (rigidFk &&
              (!validLength ||
                  !RegExp(
                    r'^[A-Za-z0-9][A-Za-z0-9._-]{0,63}$',
                  ).hasMatch(id))) ||
          [
            'x',
            'y',
            'rotationDeg',
          ].any((key) => bone[key] is! num || !number(bone[key]).isFinite)) {
        throw const FormatException('Incorrect bone');
      }
      _bones[id] = bone;
    }
    _orderedBones = _orderBones();
    trialPose = character['trialPose'] == null
        ? const []
        : objects(character['trialPose']);
    if (!rigidFk &&
        (character.containsKey('trialPose') ||
            _bones.values.any((bone) => bone.containsKey('length')))) {
      throw const FormatException('Missing rigidFk declaration');
    }
    for (final mesh in objects(character['meshes'])) {
      _meshes[mesh['partId'] as String] = mesh;
    }
    for (final expression in objects(character['expressions'])) {
      _expressions[expression['partId'] as String] = expression;
    }
    final parts = objects(character['parts']).indexed.toList();
    parts.sort((a, b) {
      final byOrder = (a.$2['drawOrder'] as int).compareTo(
        b.$2['drawOrder'] as int,
      );
      return byOrder == 0 ? a.$1.compareTo(b.$1) : byOrder;
    });
    _parts = parts.map((entry) => entry.$2).toList();
    if (rigidFk) {
      if (_bones.isEmpty || _meshes.isNotEmpty)
        throw const FormatException('Invalid rigid FK');
      final posed = _bonePoses(null, trialPose);
      for (final part in _parts) {
        if (!posed.containsKey(part['boneId']))
          throw const FormatException('Missing part bone');
        final transform = part['transform'] as Json?;
        if (transform != null &&
            (['scaleX', 'scaleY'].any((key) {
                  final value = number(transform[key]);
                  return !value.isFinite || value < 0.000001 || value > 10000;
                }) ||
                !number(transform['rotationDeg']).isFinite ||
                number(transform['rotationDeg']).abs() > 360 ||
                transform['flipX'] is! bool)) {
          throw const FormatException('Invalid part transform');
        }
        _imagePose(part, posed);
      }
    }
    _bind = _bonePoses();
    _bindImages = {
      for (final part in _parts) part['id'] as String: _imagePose(part, _bind),
    };
  }

  final Json character;
  late final bool rigidFk;
  late final List<Json> trialPose;
  final _bones = <String, Json>{};
  late final List<Json> _orderedBones;
  final _meshes = <String, Json>{};
  final _expressions = <String, Json>{};
  late final List<Json> _parts;
  late final Map<String?, Pose> _bind;
  late final Map<String, Pose> _bindImages;

  List<Json> _orderBones() {
    if (rigidFk && _bones.length > 512)
      throw const FormatException('Too many bones');
    final queue = <(Json, int)>[];
    final children = <String, List<Json>>{};
    for (final bone in _bones.values) {
      final parent = bone['parentId'] as String?;
      if (parent == null) {
        queue.add((bone, 1));
      } else {
        if (!_bones.containsKey(parent))
          throw const FormatException('Missing bone parent');
        (children[parent] ??= []).add(bone);
      }
    }
    for (var i = 0; i < queue.length; i++) {
      final (bone, depth) = queue[i];
      if (rigidFk && depth > 128)
        throw const FormatException('Bone hierarchy too deep');
      for (final child in children[bone['id']] ?? const <Json>[]) {
        queue.add((child, depth + 1));
      }
    }
    if (queue.length != _bones.length)
      throw const FormatException('Bone hierarchy cycle');
    return queue.map((item) => item.$1).toList();
  }

  Map<String?, Pose> _bonePoses([
    SceneInput? input,
    List<Json> pose = const [],
  ]) {
    final world = <String?, Pose>{null: const Pose(0, 0, 0)};
    final overrides = <String, Json>{};
    for (final change in pose) {
      final id = change['boneId'];
      final bone = _bones[id];
      if (!rigidFk ||
          id is! String ||
          bone == null ||
          overrides.containsKey(id) ||
          change['rotationDeg'] is! num ||
          !number(change['rotationDeg']).isFinite ||
          ['dx', 'dy'].any(
            (key) =>
                change.containsKey(key) &&
                (bone['parentId'] != null ||
                    change[key] is! num ||
                    !number(change[key]).isFinite),
          )) {
        throw const FormatException('Incorrect trial pose');
      }
      overrides[id] = change;
    }
    for (final bone in _orderedBones) {
      final id = bone['id'] as String;
      final parent = world[bone['parentId'] as String?]!;
      final change = overrides[id];
      final origin = parent.map(
        number(bone['x']) + number(change?['dx'] ?? 0),
        number(bone['y']) + number(change?['dy'] ?? 0),
      );
      final rotation = rigidFk
          ? number(bone['rotationDeg']).remainder(360).toDouble() +
                number(change?['rotationDeg'] ?? 0).remainder(360).toDouble()
          : input != null && input.boneId == id
          ? input.rotationDeg
          : number(bone['rotationDeg']);
      final next = Pose(
        origin.x,
        origin.y,
        parent.angle + rotation * (math.pi / 180),
      );
      final end = next.map(number(bone['length'] ?? 0), 0);
      if (![
        next.x,
        next.y,
        next.angle,
        end.x,
        end.y,
      ].every((value) => value.isFinite)) {
        throw const FormatException('Bone transform overflows');
      }
      world[id] = next;
    }
    return world;
  }

  Pose _imagePose(Json part, Map<String?, Pose> world) {
    final bone = world[part['boneId'] as String?]!;
    final anchor = bone.map(number(part['x']), number(part['y']));
    final transform = part['transform'] as Json?;
    final angle =
        bone.angle +
        (transform == null ? 0.0 : number(transform['rotationDeg'])) *
            math.pi /
            180;
    final (sx, sy) = _imageScale(part);
    final topLeft = Pose(
      anchor.x,
      anchor.y,
      angle,
    ).map(-number(part['pivotX']) * sx, -number(part['pivotY']) * sy);
    if (![topLeft.x, topLeft.y, angle].every((value) => value.isFinite)) {
      throw const FormatException('Part transform overflows');
    }
    return Pose(topLeft.x, topLeft.y, angle);
  }

  (double, double) _imageScale(Json part) {
    final transform = part['transform'] as Json?;
    if (transform == null) return (1, 1);
    return (
      number(transform['scaleX']) * (transform['flipX'] == true ? -1 : 1),
      number(transform['scaleY']),
    );
  }

  MeshDraw _deform(Json mesh, Pose image, Map<String?, Pose> world) {
    final vertices = objects(mesh['vertices']);
    final positions = <Point>[];
    final uvs = <Point>[];
    for (final vertex in vertices) {
      final rest = image.map(number(vertex['x']), number(vertex['y']));
      var x = 0.0;
      var y = 0.0;
      for (final weight in objects(vertex['weights'])) {
        final id = weight['boneId'] as String;
        final local = _bind[id]!.inverse(rest.x, rest.y);
        final moved = world[id]!.map(local.x, local.y);
        final influence = number(weight['value']);
        x += moved.x * influence;
        y += moved.y * influence;
      }
      positions.add((x: x, y: y));
      uvs.add((x: number(vertex['u']), y: number(vertex['v'])));
    }
    return (
      positions: positions,
      uvs: uvs,
      indices: [
        for (final triangle in mesh['triangles'] as List)
          ...(triangle as List).cast<int>(),
      ],
    );
  }

  ({Map<String?, Pose> world, List<PartDraw> draws}) evaluate([
    SceneInput? input,
    List<Json> pose = const [],
  ]) {
    final world = _bonePoses(input, pose);
    final draws = <PartDraw>[];
    for (final part in _parts) {
      final opacity = number(part['opacity']);
      if (part['visible'] != true || opacity == 0) continue;
      final id = part['id'] as String;
      final expression = _expressions[id];
      var asset = part['assetId'] as String;
      if (expression != null) {
        final requested = input?.expressionId == expression['id']
            ? input?.variantId
            : null;
        final variants = objects(expression['variants']);
        final variant = variants.firstWhere(
          (variant) => variant['id'] == requested,
          orElse: () => variants.firstWhere(
            (variant) => variant['id'] == expression['defaultVariantId'],
          ),
        );
        asset = variant['assetId'] as String;
      }
      final mesh = _meshes[id];
      final (scaleX, scaleY) = _imageScale(part);
      draws.add((
        id: id,
        assetId: asset,
        opacity: opacity,
        pose: _imagePose(part, world),
        scaleX: scaleX,
        scaleY: scaleY,
        mesh: mesh == null ? null : _deform(mesh, _bindImages[id]!, world),
      ));
    }
    return (world: world, draws: draws);
  }
}
