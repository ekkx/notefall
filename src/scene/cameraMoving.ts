// True while the camera is moved by hand (cameraMove.ts). `CameraSync` then shows the camera that is WRITTEN (the edit target: the selected keyframe's, else the base's)
// and not the one of the playhead's time, which would pull it back every frame. Never true in an export: nobody moves it there.
let moving = false
export const cameraMoving = (): boolean => moving
export const setCameraMoving = (on: boolean): void => void (moving = on)
