import {Config} from '@remotion/cli/config';

// System Chrome for Linux headless rendering. Remotion would otherwise download
// its own Chrome Headless Shell; the box already ships google-chrome 151.
Config.setBrowserExecutable('/usr/bin/google-chrome');

// No GPU on this machine (/dev/dri is absent), so WebGL must go through
// SwiftShader. "swangle" is ANGLE-on-SwiftShader and renders <ThreeCanvas>
// reliably in headless Chrome; "angle" alone falls over without a DRI device.
Config.setChromiumOpenGlRenderer('swangle');

// Video frame format: jpeg keeps MP4 renders fast. `remotion still` always
// writes PNG, which is what we use for frame-accurate previews.
Config.setVideoImageFormat('jpeg');
Config.setOverwriteOutput(true);
