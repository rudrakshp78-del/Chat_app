import React, { useRef, useState } from "react";
import {
  Box,
  Button,
  Dialog,
  DialogActions,
  DialogContent,
  DialogTitle,
  FormControlLabel,
  Stack,
  Switch,
  TextField,
  ToggleButton,
  ToggleButtonGroup,
  Typography,
} from "@mui/material";
import { UploadSimple } from "phosphor-react";
import { useDispatch } from "react-redux";
import { featuresApi } from "../../utils/featuresApi";
import { showSnackbar } from "../../redux/slices/app";

const StickerMakerDialog = ({ open, onClose, onCreated }) => {
  const dispatch = useDispatch();
  const canvasRef = useRef(null);
  const [name, setName] = useState("My Sticker");
  const [shape, setShape] = useState("circle");
  const [removeBg, setRemoveBg] = useState(false);
  const [previewUrl, setPreviewUrl] = useState("");
  const [rawImg, setRawImg] = useState(null);
  const [saving, setSaving] = useState(false);

  const renderSticker = (img, nextShape = shape, nextRemoveBg = removeBg) => {
    const canvas = canvasRef.current;
    if (!canvas || !img) return;
    const size = 256;
    canvas.width = size;
    canvas.height = size;
    const ctx = canvas.getContext("2d");
    ctx.clearRect(0, 0, size, size);

    ctx.save();
    ctx.beginPath();
    if (nextShape === "circle") {
      ctx.arc(size / 2, size / 2, size / 2 - 10, 0, Math.PI * 2);
    } else if (nextShape === "rounded") {
      const r = 36;
      const x = 10;
      const y = 10;
      const w = size - 20;
      const h = size - 20;
      ctx.moveTo(x + r, y);
      ctx.arcTo(x + w, y, x + w, y + h, r);
      ctx.arcTo(x + w, y + h, x, y + h, r);
      ctx.arcTo(x, y + h, x, y, r);
      ctx.arcTo(x, y, x + w, y, r);
    } else {
      ctx.rect(10, 10, size - 20, size - 20);
    }
    ctx.closePath();
    ctx.clip();

    // Cover crop
    const scale = Math.max(size / img.width, size / img.height);
    const dw = img.width * scale;
    const dh = img.height * scale;
    ctx.drawImage(img, (size - dw) / 2, (size - dh) / 2, dw, dh);

    // Simple corner-sampled background removal
    if (nextRemoveBg) {
      const imageData = ctx.getImageData(0, 0, size, size);
      const d = imageData.data;
      const r0 = d[0];
      const g0 = d[1];
      const b0 = d[2];
      for (let i = 0; i < d.length; i += 4) {
        const dist = Math.hypot(d[i] - r0, d[i + 1] - g0, d[i + 2] - b0);
        if (dist < 48) d[i + 3] = 0;
      }
      ctx.putImageData(imageData, 0, 0);
    }
    ctx.restore();

    // Crisp white sticker border
    ctx.save();
    ctx.strokeStyle = "#ffffff";
    ctx.lineWidth = 8;
    ctx.beginPath();
    if (nextShape === "circle") {
      ctx.arc(size / 2, size / 2, size / 2 - 10, 0, Math.PI * 2);
    } else if (nextShape === "rounded") {
      ctx.roundRect ? ctx.roundRect(10, 10, size - 20, size - 20, 36) : ctx.rect(10, 10, size - 20, size - 20);
    } else {
      ctx.rect(10, 10, size - 20, size - 20);
    }
    ctx.stroke();
    ctx.restore();

    setPreviewUrl(canvas.toDataURL("image/png"));
  };

  const handleFile = (e) => {
    const file = e.target.files?.[0];
    if (!file) return;
    const reader = new FileReader();
    reader.onload = () => {
      const img = new Image();
      img.onload = () => {
        setRawImg(img);
        renderSticker(img, shape, removeBg);
      };
      img.src = reader.result;
    };
    reader.readAsDataURL(file);
  };

  const handleSave = async () => {
    if (!previewUrl) return;
    setSaving(true);
    try {
      const res = await featuresApi.createSticker({ name, dataUrl: previewUrl });
      dispatch(showSnackbar({ severity: "success", message: "Custom sticker saved!" }));
      if (onCreated) onCreated(res.data?.data);
      onClose();
    } catch (err) {
      dispatch(showSnackbar({ severity: "error", message: err?.message || "Failed to save sticker" }));
    } finally {
      setSaving(false);
    }
  };

  return (
    <Dialog open={open} onClose={onClose} fullWidth maxWidth="xs">
      <DialogTitle>Sticker Maker</DialogTitle>
      <DialogContent>
        <Stack spacing={2} alignItems="center" mt={1}>
          <Button variant="outlined" component="label" startIcon={<UploadSimple size={18} />}>
            Pick Photo
            <input type="file" accept="image/*" hidden onChange={handleFile} />
          </Button>
          <Box
            sx={{
              width: 180,
              height: 180,
              borderRadius: 2,
              bgcolor: "action.hover",
              display: "flex",
              alignItems: "center",
              justifyContent: "center",
              overflow: "hidden",
            }}
          >
            <canvas ref={canvasRef} style={{ width: 170, height: 170, display: rawImg ? "block" : "none" }} />
            {!rawImg && <Typography variant="caption" color="text.secondary">Preview</Typography>}
          </Box>
          <ToggleButtonGroup
            size="small"
            exclusive
            value={shape}
            onChange={(_, v) => {
              if (!v) return;
              setShape(v);
              if (rawImg) renderSticker(rawImg, v, removeBg);
            }}
          >
            <ToggleButton value="circle">Circle</ToggleButton>
            <ToggleButton value="rounded">Rounded</ToggleButton>
            <ToggleButton value="square">Square</ToggleButton>
          </ToggleButtonGroup>
          <FormControlLabel
            control={
              <Switch
                checked={removeBg}
                onChange={(e) => {
                  setRemoveBg(e.target.checked);
                  if (rawImg) renderSticker(rawImg, shape, e.target.checked);
                }}
              />
            }
            label="Auto-remove solid background"
          />
          <TextField
            size="small"
            fullWidth
            label="Sticker Name"
            value={name}
            onChange={(e) => setName(e.target.value)}
          />
        </Stack>
      </DialogContent>
      <DialogActions>
        <Button onClick={onClose}>Cancel</Button>
        <Button variant="contained" onClick={handleSave} disabled={!previewUrl || saving}>
          {saving ? "Saving..." : "Save Sticker"}
        </Button>
      </DialogActions>
    </Dialog>
  );
};

export default StickerMakerDialog;
