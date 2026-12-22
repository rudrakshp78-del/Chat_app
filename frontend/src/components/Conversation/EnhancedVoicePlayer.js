import React, { useRef, useState, useEffect } from "react";
import { Box, Chip, IconButton, Stack, Typography } from "@mui/material";
import { Pause, Play } from "phosphor-react";

const SPEEDS = [1, 1.5, 2];
const BARS = [0.35, 0.65, 0.9, 0.5, 0.8, 0.45, 0.95, 0.6, 0.75, 0.4, 0.85, 0.55, 0.7, 0.9, 0.5, 0.65, 0.4, 0.8, 0.6, 0.45];

const EnhancedVoicePlayer = ({ src, duration = 0, transcript = "", outgoing = false }) => {
  const audioRef = useRef(null);
  const [playing, setPlaying] = useState(false);
  const [speedIdx, setSpeedIdx] = useState(0);
  const [progress, setProgress] = useState(0);
  const [currentTime, setCurrentTime] = useState(0);
  const [showTranscript, setShowTranscript] = useState(false);

  useEffect(() => {
    const a = audioRef.current;
    if (!a) return;
    a.playbackRate = SPEEDS[speedIdx];
  }, [speedIdx]);

  const togglePlay = () => {
    const a = audioRef.current;
    if (!a) return;
    if (playing) {
      a.pause();
      setPlaying(false);
    } else {
      a.play().catch(() => {});
      setPlaying(true);
    }
  };

  const handleSeek = (barIdx) => {
    const a = audioRef.current;
    if (!a || !a.duration) return;
    const ratio = barIdx / BARS.length;
    a.currentTime = ratio * a.duration;
    setProgress(ratio * 100);
  };

  const formatSec = (s) => {
    const val = Math.max(0, Math.floor(s || 0));
    const m = Math.floor(val / 60);
    const sec = val % 60;
    return `${m}:${sec < 10 ? "0" : ""}${sec}`;
  };

  return (
    <Box sx={{ minWidth: 210, maxWidth: 280 }}>
      <audio
        ref={audioRef}
        src={src}
        preload="metadata"
        onTimeUpdate={(e) => {
          const a = e.currentTarget;
          if (a.duration > 0) {
            setProgress((a.currentTime / a.duration) * 100);
            setCurrentTime(a.currentTime);
          }
        }}
        onEnded={() => {
          setPlaying(false);
          setProgress(0);
          setCurrentTime(0);
        }}
      />
      <Stack direction="row" spacing={1} alignItems="center">
        <IconButton
          size="small"
          onClick={togglePlay}
          sx={{
            bgcolor: outgoing ? "rgba(255,255,255,0.22)" : "rgba(0,168,132,0.16)",
            color: outgoing ? "#fff" : "#00A884",
          }}
        >
          {playing ? <Pause size={16} weight="fill" /> : <Play size={16} weight="fill" />}
        </IconButton>

        {/* Interactive waveform scrubber */}
        <Stack direction="row" spacing={0.35} alignItems="center" sx={{ flex: 1, height: 28 }}>
          {BARS.map((h, i) => {
            const pct = (i / BARS.length) * 100;
            const active = pct <= progress;
            return (
              <Box
                key={i}
                onClick={() => handleSeek(i)}
                sx={{
                  width: 3,
                  height: `${Math.round(h * 24)}px`,
                  borderRadius: 1,
                  cursor: "pointer",
                  bgcolor: active
                    ? outgoing
                      ? "#fff"
                      : "#00A884"
                    : outgoing
                    ? "rgba(255,255,255,0.35)"
                    : "rgba(100,116,139,0.35)",
                  transition: "background-color 0.12s",
                }}
              />
            );
          })}
        </Stack>

        <Chip
          size="small"
          label={`${SPEEDS[speedIdx]}x`}
          onClick={() => setSpeedIdx((speedIdx + 1) % SPEEDS.length)}
          sx={{
            height: 20,
            fontSize: 10,
            fontWeight: 700,
            cursor: "pointer",
            color: outgoing ? "#fff" : undefined,
            bgcolor: outgoing ? "rgba(255,255,255,0.2)" : undefined,
          }}
        />
      </Stack>

      <Stack direction="row" justifyContent="space-between" alignItems="center" mt={0.25}>
        <Typography variant="caption" sx={{ fontSize: 10, opacity: 0.8 }}>
          {formatSec(currentTime || duration)}
        </Typography>
        {transcript && (
          <Typography
            variant="caption"
            onClick={() => setShowTranscript((v) => !v)}
            sx={{ fontSize: 10, cursor: "pointer", textDecoration: "underline", opacity: 0.9 }}
          >
            {showTranscript ? "Hide text" : "Transcript"}
          </Typography>
        )}
      </Stack>
      {showTranscript && transcript && (
        <Typography variant="caption" display="block" sx={{ mt: 0.5, fontStyle: "italic", opacity: 0.9 }}>
          "{transcript}"
        </Typography>
      )}
    </Box>
  );
};

export default EnhancedVoicePlayer;
