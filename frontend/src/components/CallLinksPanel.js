import React, { useEffect, useState } from "react";
import {
  Box,
  Button,
  Chip,
  Dialog,
  DialogActions,
  DialogContent,
  DialogTitle,
  IconButton,
  List,
  ListItem,
  ListItemText,
  Stack,
  TextField,
  ToggleButton,
  ToggleButtonGroup,
  Typography,
} from "@mui/material";
import { Copy, Link as LinkIcon, Phone, VideoCamera } from "phosphor-react";
import { useDispatch } from "react-redux";
import { useNavigate } from "react-router-dom";
import { featuresApi } from "../utils/featuresApi";
import { showSnackbar } from "../redux/slices/app";

const CallLinksPanel = () => {
  const dispatch = useDispatch();
  const navigate = useNavigate();
  const [links, setLinks] = useState([]);
  const [open, setOpen] = useState(false);
  const [title, setTitle] = useState("Team Hangout");
  const [callType, setCallType] = useState("video");

  const load = () => {
    featuresApi
      .getCallLinks()
      .then((res) => setLinks(res.data?.data || []))
      .catch(() => {});
  };

  useEffect(() => {
    load();
  }, []);

  const handleCreate = async () => {
    try {
      const res = await featuresApi.createCallLink({ title, callType });
      const created = res.data?.data;
      if (created?.code) {
        const url = `${window.location.origin}/call-link/${created.code}`;
        navigator.clipboard?.writeText(url).catch(() => {});
        dispatch(showSnackbar({ severity: "success", message: `Call link created & copied!` }));
      }
      setOpen(false);
      load();
    } catch (err) {
      dispatch(showSnackbar({ severity: "error", message: err?.message || "Could not create link" }));
    }
  };

  return (
    <Box sx={{ py: 1 }}>
      <Stack direction="row" justifyContent="space-between" alignItems="center" mb={0.75}>
        <Typography variant="caption" fontWeight={700} color="text.secondary">
          CALL LINKS
        </Typography>
        <Button
          size="small"
          startIcon={<LinkIcon size={14} />}
          onClick={() => setOpen(true)}
          sx={{ textTransform: "none", fontSize: 12 }}
        >
          Create Link
        </Button>
      </Stack>

      {links.length > 0 && (
        <List dense disablePadding>
          {links.slice(0, 3).map((l) => {
            const url = `${window.location.origin}/call-link/${l.code}`;
            return (
              <ListItem
                key={l._id}
                sx={{ px: 0.5, borderRadius: 1.5, mb: 0.25 }}
                secondaryAction={
                  <Stack direction="row" spacing={0.5}>
                    <IconButton
                      size="small"
                      onClick={() => {
                        navigator.clipboard?.writeText(url).catch(() => {});
                        dispatch(showSnackbar({ severity: "info", message: "Link copied!" }));
                      }}
                    >
                      <Copy size={14} />
                    </IconButton>
                    <Chip
                      size="small"
                      label="Open"
                      onClick={() => navigate(`/call-link/${l.code}`)}
                      sx={{ height: 22, fontSize: 10 }}
                    />
                  </Stack>
                }
              >
                <ListItemText
                  primary={l.title}
                  secondary={l.callType === "video" ? "Video call link" : "Audio call link"}
                  primaryTypographyProps={{ variant: "body2", noWrap: true }}
                  secondaryTypographyProps={{ variant: "caption" }}
                />
              </ListItem>
            );
          })}
        </List>
      )}

      <Dialog open={open} onClose={() => setOpen(false)} fullWidth maxWidth="xs">
        <DialogTitle>Create Shareable Call Link</DialogTitle>
        <DialogContent>
          <Stack spacing={1.5} mt={1}>
            <TextField
              size="small"
              label="Call Title"
              value={title}
              onChange={(e) => setTitle(e.target.value)}
            />
            <ToggleButtonGroup
              size="small"
              exclusive
              value={callType}
              onChange={(_, v) => v && setCallType(v)}
            >
              <ToggleButton value="video">
                <VideoCamera size={16} style={{ marginRight: 6 }} /> Video
              </ToggleButton>
              <ToggleButton value="audio">
                <Phone size={16} style={{ marginRight: 6 }} /> Audio
              </ToggleButton>
            </ToggleButtonGroup>
          </Stack>
        </DialogContent>
        <DialogActions>
          <Button onClick={() => setOpen(false)}>Cancel</Button>
          <Button variant="contained" onClick={handleCreate}>Create & Copy</Button>
        </DialogActions>
      </Dialog>
    </Box>
  );
};

export default CallLinksPanel;
