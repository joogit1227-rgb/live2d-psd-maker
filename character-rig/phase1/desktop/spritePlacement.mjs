export function placeSprite(sprite, placement) {
  sprite.position.set(placement.pose.x, placement.pose.y);
  sprite.rotation = placement.pose.angle;
  sprite.scale.set(placement.scaleX, placement.scaleY);
  sprite.alpha = placement.opacity;
}
