import 'dart:convert';
import 'dart:io';

import '../flutter/lib/scene.dart';

List<double> point(Point value) => [value.x, value.y];
List<double> pose(Pose value) => [value.x, value.y, value.angle];

void main(List<String> args) {
  final cases = objects(jsonDecode(File(args.single).readAsStringSync()));
  final frames = [
    for (final test in cases)
      tryEvaluate(test['character'] as Json, test['input'] as Json?),
  ];
  stdout.write(jsonEncode(frames));
}

Json tryEvaluate(Json character, Json? input) {
  try {
    final frame = Scene(
      character,
    ).evaluate(input == null ? null : SceneInput.fromJson(input));
    return {
      'bones': {
        for (final entry in frame.world.entries)
          if (entry.key != null) entry.key!: pose(entry.value),
      },
      'draws': [
        for (final draw in frame.draws)
          {
            'id': draw.id,
            'asset': draw.assetId,
            'opacity': draw.opacity,
            'pose': pose(draw.pose),
            if (draw.mesh case final mesh?)
              'mesh': {
                'positions': mesh.positions.map(point).toList(),
                'uvs': mesh.uvs.map(point).toList(),
                'indices': mesh.indices,
              },
          },
      ],
    };
  } catch (error) {
    return {'error': error.runtimeType.toString()};
  }
}
