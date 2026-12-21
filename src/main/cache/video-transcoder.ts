import { execFile } from 'node:child_process';
import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { promisify } from 'node:util';

const execFileAsync = promisify(execFile);

export interface VideoPlayability {
  needsTranscode: boolean;
  videoCodec: string | null;
  audioCodecs: string[];
}

export interface VideoResolveResult {
  filePath: string;
  mimeType: string;
  transcoded: boolean;
}

const inFlightTranscodes = new Map<string, Promise<VideoResolveResult>>();

function findBinary(name: string): string {
  const exeName = process.platform === 'win32' && !name.toLowerCase().endsWith('.exe') ? `${name}.exe` : name;
  const resBase = (process as NodeJS.Process & { resourcesPath?: string }).resourcesPath;
  const candidates = [
    ...(resBase ? [path.join(resBase, 'bin', exeName), path.join(resBase, 'bin', name)] : []),
    ...(process.platform === 'darwin' ? [`/opt/homebrew/bin/${name}`, `/usr/local/bin/${name}`] : []),
    exeName,
    name,
  ];
  return candidates.find((p) => fs.existsSync(p)) ?? exeName;
}

export async function probeVideoCodecs(sourcePath: string): Promise<VideoPlayability> {
  const ext = path.extname(sourcePath).toLowerCase();
  const webSafeContainers = new Set(['.mp4', '.m4v', '.webm']);
  const ffprobeBin = findBinary('ffprobe');

  try {
    const { stdout } = await execFileAsync(
      ffprobeBin,
      ['-v', 'quiet', '-print_format', 'json', '-show_streams', sourcePath],
      { windowsHide: true }
    );
    const parsed = JSON.parse(stdout) as { streams?: Array<{ codec_type?: string; codec_name?: string }> };
    const streams = parsed.streams ?? [];
    const videoCodec = streams.find((s) => s.codec_type === 'video')?.codec_name?.toLowerCase() ?? null;
    const audioCodecs = streams
      .filter((s) => s.codec_type === 'audio' && typeof s.codec_name === 'string')
      .map((s) => s.codec_name!.toLowerCase());

    const safeVideo = videoCodec === 'h264' || videoCodec === 'vp8' || videoCodec === 'vp9' || videoCodec === 'av1';
    const unsafeAudio = audioCodecs.some((c) => ['pcm_mulaw', 'pcm_alaw', 'pcm_s16le', 'pcm_s24le', 'apple_apac'].includes(c));
    const needsTranscode = !webSafeContainers.has(ext) || !safeVideo || unsafeAudio;

    return { needsTranscode, videoCodec, audioCodecs };
  } catch {
    return { needsTranscode: !webSafeContainers.has(ext), videoCodec: null, audioCodecs: [] };
  }
}

function defaultVideoMime(ext: string): string {
  switch (ext.toLowerCase()) {
    case '.webm':
      return 'video/webm';
    case '.mov':
      return 'video/quicktime';
    case '.3gp':
      return 'video/3gpp';
    default:
      return 'video/mp4';
  }
}

/**
 * Resolves a web-playable video path for Chromium Range 206 streaming,
 * transcoding non-web streams (mjpeg+pcm_mulaw, hevc+apple_apac, hevc+pcm_s16le, .3gp)
 * into cached H.264/AAC MP4s inside local AppSupport cache.
 */
export async function resolvePlayableVideo(
  mediaId: string,
  sourcePath: string,
  transcodeOutPath: string
): Promise<VideoResolveResult> {
  if (fs.existsSync(transcodeOutPath)) {
    return { filePath: transcodeOutPath, mimeType: 'video/mp4', transcoded: true };
  }

  const probe = await probeVideoCodecs(sourcePath);
  if (!probe.needsTranscode) {
    return { filePath: sourcePath, mimeType: defaultVideoMime(path.extname(sourcePath)), transcoded: false };
  }

  const existing = inFlightTranscodes.get(mediaId);
  if (existing) return existing;

  const task = (async (): Promise<VideoResolveResult> => {
    const dir = path.dirname(transcodeOutPath);
    fs.mkdirSync(dir, { recursive: true });
    const tmpPath = path.join(dir, `.${crypto.randomUUID()}.tmp.mp4`);
    const ffmpegBin = findBinary('ffmpeg');

    try {
      const commonHead = ['-y', '-nostdin', '-v', 'error', '-i', sourcePath, '-map', '0:v:0', '-map', '0:a:0?'];
      const tailAudio = ['-c:a', 'aac', '-b:a', '128k', '-ac', '2', '-movflags', '+faststart', tmpPath];

      let transcodedOk = false;
      if (process.platform === 'darwin') {
        try {
          await execFileAsync(
            ffmpegBin,
            [...commonHead, '-c:v', 'h264_videotoolbox', '-b:v', '6M', '-pix_fmt', 'yuv420p', ...tailAudio],
            { maxBuffer: 8 * 1024 * 1024, windowsHide: true }
          );
          transcodedOk = fs.existsSync(tmpPath) && fs.statSync(tmpPath).size > 0;
        } catch {
          if (fs.existsSync(tmpPath)) fs.unlinkSync(tmpPath);
        }
      }

      if (!transcodedOk) {
        await execFileAsync(
          ffmpegBin,
          [...commonHead, '-c:v', 'libx264', '-preset', 'veryfast', '-crf', '22', '-pix_fmt', 'yuv420p', ...tailAudio],
          { maxBuffer: 8 * 1024 * 1024, windowsHide: true }
        );
      }

      fs.renameSync(tmpPath, transcodeOutPath);
      return { filePath: transcodeOutPath, mimeType: 'video/mp4', transcoded: true };
    } catch (err) {
      if (fs.existsSync(tmpPath)) fs.unlinkSync(tmpPath);
      throw err;
    }
  })().finally(() => {
    inFlightTranscodes.delete(mediaId);
  });

  inFlightTranscodes.set(mediaId, task);
  return task;
}
