import 'dart:convert';
import 'dart:io';

import '../lib/scene.dart';

void main(List<String> args) {
  final character = jsonDecode(File(args.single).readAsStringSync()) as Json;
  final scene = Scene(character);
  stdout.write(
    jsonEncode([
      for (final pose in [<Json>[], scene.trialPose])
        [
          for (final part in scene.evaluate(null, pose).draws)
            if (part.mesh case final mesh?)
              {
                'id': part.id,
                'positions': [
                  for (final point in mesh.positions) [point.x, point.y],
                ],
                'uvs': [
                  for (final point in mesh.uvs) [point.x, point.y],
                ],
                'indices': mesh.indices,
              },
        ],
    ]),
  );
}
