# nougan_video_preview.py — Nougan Video Preview: frames (+ audio) -> a temp MP4 shown on the node.
# Passes IMAGE and AUDIO straight through, so it can sit in the middle of a graph.
# Encodes with PyAV (bundled with ComfyUI). Files go to ComfyUI's temp folder.

import os
import uuid
from fractions import Fraction

import av
import numpy as np

import folder_paths


def _add_audio(container, audio, seconds):
    wave = audio["waveform"][0].cpu().numpy().astype(np.float32)   # [channels, samples]
    wave = wave[:2]
    rate = int(audio["sample_rate"])
    wave = np.ascontiguousarray(wave[:, : int(round(seconds * rate))])   # never outlast the picture
    if wave.shape[1] == 0:
        return None
    layout = "mono" if wave.shape[0] == 1 else "stereo"
    stream = container.add_stream("aac", rate=48000, layout=layout)
    frame = av.AudioFrame.from_ndarray(wave, format="fltp", layout=layout)
    frame.sample_rate = rate
    return stream, frame, av.AudioResampler(format="fltp", layout=layout, rate=48000)


def _encode(path, images, fps, audio):
    height, width = images[0].shape[0], images[0].shape[1]
    w, h = width - width % 2, height - height % 2      # H.264 4:2:0 needs even sides
    if w < 2 or h < 2:
        raise ValueError("Nougan Video Preview: frames are too small to encode.")
    rate = Fraction(float(fps)).limit_denominator(1001)

    with av.open(path, "w", options={"movflags": "faststart"}) as container:
        video = container.add_stream("libx264", rate=rate)
        video.width, video.height, video.pix_fmt = w, h, "yuv420p"
        video.options = {"crf": "19", "preset": "veryfast"}
        # every stream must be added before the first packet is written
        sound = _add_audio(container, audio, len(images) / float(rate)) if audio is not None else None

        for image in images:
            rgb = (image.cpu().numpy()[:h, :w, :3] * 255.0).clip(0, 255).astype(np.uint8)
            frame = av.VideoFrame.from_ndarray(np.ascontiguousarray(rgb), format="rgb24")
            container.mux(video.encode(frame))
        container.mux(video.encode(None))

        if sound:
            stream, frame, resampler = sound
            for part in resampler.resample(frame) + resampler.resample(None):
                part.pts = None
                container.mux(stream.encode(part))
            container.mux(stream.encode(None))
    return w, h


class NouganVideoPreview:
    @classmethod
    def INPUT_TYPES(cls):
        return {
            "required": {
                "images": ("IMAGE",),
                "fps": ("FLOAT", {"default": 24.0, "min": 1.0, "max": 240.0, "step": 0.001}),
            },
            "optional": {"audio": ("AUDIO",)},
        }

    RETURN_TYPES = ("IMAGE", "AUDIO")
    RETURN_NAMES = ("images", "audio")
    FUNCTION = "preview"
    OUTPUT_NODE = True
    CATEGORY = "Nougan/video"
    DESCRIPTION = "Plays frames (and audio) on the node. Nothing is saved to the output folder."

    def preview(self, images, fps, audio=None):
        temp = folder_paths.get_temp_directory()
        os.makedirs(temp, exist_ok=True)
        name = f"nougan_preview_{uuid.uuid4().hex[:12]}.mp4"
        w, h = _encode(os.path.join(temp, name), images, fps, audio)
        info = {"filename": name, "subfolder": "", "type": "temp",
                "width": w, "height": h, "fps": float(fps), "frames": len(images)}
        return {"ui": {"nougan_video": [info]}, "result": (images, audio)}
