import {
  Box,
  Stack,
  Typography,
  Link,
  IconButton,
  Divider,
  Button,
  Dialog,
  DialogTitle,
  DialogContent,
  DialogActions,
  TextField,
} from "@mui/material";
import React, { useState, useEffect } from "react";
import {
  Search,
  SearchIconWrapper,
  StyledInputBase,
} from "../../components/Search";
import { SimpleBarStyle } from "../../components/Scrollbar";
import { MagnifyingGlass, Plus, Users, Link as LinkIcon } from "phosphor-react";
import { useTheme } from "@mui/material/styles";
import { useDispatch } from "react-redux";
import ChatElement from "../../components/ChatElement";
import CreateGroup from "../../sections/dashboard/CreateGroup";
import GroupConversation from "../../components/Group/GroupConversation";
import useResponsive from "../../hooks/useResponsive";
import { featuresApi } from "../../utils/featuresApi";
import {
  FetchAllUsers,
  FetchFriends,
  FetchUsers,
  showSnackbar,
} from "../../redux/slices/app";
import { isFriendPinned } from "../../utils/chatSettingsHelpers";
import {
  getGroupsSnapshot,
  fetchGroupsFromServer,
} from "../../utils/chatStatesStore";
import ProfileMenu from "../../layouts/dashboard/ProfileMenu";

const Group = () => {
  const theme = useTheme();
  const dispatch = useDispatch();
  const isDesktop = useResponsive("up", "md");
  const [openDialog, setOpenDialog] = useState(false);
  const [activeGroupId, setActiveGroupId] = useState(null);
  const [openJoinDialog, setOpenJoinDialog] = useState(false);
  const [inviteCode, setInviteCode] = useState("");

  useEffect(() => {
    if (!openDialog) return;
    window.__backHandlers = window.__backHandlers || [];
    const handler = () => {
      setOpenDialog(false);
      return true;
    };
    window.__backHandlers.push(handler);
    return () => {
      const idx = window.__backHandlers.indexOf(handler);
      if (idx !== -1) window.__backHandlers.splice(idx, 1);
    };
  }, [openDialog]);
  const [searchQuery, setSearchQuery] = useState("");
  const [, setPinTick] = useState(0);
  const [customGroups, setCustomGroups] = useState(getGroupsSnapshot);

  useEffect(() => {
    // Pre-fetch real users & MongoDB groups
    dispatch(FetchAllUsers());
    dispatch(FetchFriends());
    dispatch(FetchUsers());
    fetchGroupsFromServer();
  }, [dispatch]);

  useEffect(() => {
    const syncGroups = () => {
      setCustomGroups([...getGroupsSnapshot()]);
    };
    const syncPins = () => {
      setPinTick((t) => t + 1);
    };
    window.addEventListener("groups_updated", syncGroups);
    window.addEventListener("friendship_updated", syncPins);
    return () => {
      window.removeEventListener("groups_updated", syncGroups);
      window.removeEventListener("friendship_updated", syncPins);
    };
  }, []);

  const handleCloseDailog = () => {
    setOpenDialog(false);
  };

  const allGroups = React.useMemo(() => {
    if (!searchQuery.trim()) return customGroups;
    const q = searchQuery.trim().toLowerCase();
    return customGroups.filter((el) => el?.name?.toLowerCase().includes(q));
  }, [customGroups, searchQuery]);

  const pinnedGroups = allGroups.filter(
    (el) => Boolean(el.pinned || isFriendPinned(el.id))
  );
  const unpinnedGroups = allGroups.filter(
    (el) => !el.pinned && !isFriendPinned(el.id)
  );

  const handleJoinByInvite = async () => {
    if (!inviteCode.trim()) return;
    try {
      const res = await featuresApi.joinGroupByInvite(inviteCode.trim());
      await fetchGroupsFromServer();
      setOpenJoinDialog(false);
      setInviteCode("");
      if (res.data?.data?._id) setActiveGroupId(res.data.data._id);
      dispatch(showSnackbar({ severity: "success", message: "Joined group!" }));
    } catch (err) {
      dispatch(showSnackbar({ severity: "error", message: err?.message || "Invalid invite code" }));
    }
  };

  return (
    <>
      <Stack direction="row" sx={{ width: "100%", height: "100%", minHeight: 0 }}>
        {/* left */}
        {(!activeGroupId || isDesktop) && (
        <Box
          sx={{
            height: "100%",
            backgroundColor: (theme) =>
              theme.palette.mode === "light"
                ? "#F8FAFF"
                : theme.palette.background.paper,
            width: { xs: "100%", md: 320 },
            minWidth: { md: 320 },
            boxShadow: { xs: "none", md: "0px 0px 2px rgba(0, 0, 0, 0.25)" },
            display: "flex",
            flexDirection: "column",
          }}
        >
          <Stack
            pt={{ xs: 0.75, sm: 1.5 }}
            px={{ xs: 1.75, sm: 2.5 }}
            pb={0}
            spacing={{ xs: 1.25, sm: 2 }}
            sx={{ height: "100%", flex: 1, minHeight: 0 }}
          >
            <Stack direction="row" alignItems="center" justifyContent="space-between">
              <Typography variant="h5">Groups</Typography>
              <ProfileMenu />
            </Stack>
            <Stack sx={{ width: "100%" }}>
              <Search>
                <SearchIconWrapper>
                  <MagnifyingGlass color="#709CE6" />
                </SearchIconWrapper>

                <StyledInputBase
                  placeholder="Search groups..."
                  value={searchQuery}
                  onChange={(e) => setSearchQuery(e.target.value)}
                  inputProps={{
                    "aria-label": "search",
                  }}
                />
              </Search>
            </Stack>
            <Stack
              direction="row"
              justifyContent="space-between"
              alignItems={"center"}
            >
              <Typography
                variant="subtitle2"
                component={Link}
                onClick={() => setOpenDialog(true)}
                sx={{ cursor: "pointer", textDecoration: "none" }}
              >
                Create New Group
              </Typography>
              <IconButton
                onClick={() => {
                  setOpenDialog(true);
                }}
              >
                <Plus style={{ color: theme.palette.primary.main }} />
              </IconButton>
            </Stack>
            <Button
              size="small"
              variant="outlined"
              startIcon={<LinkIcon size={15} />}
              onClick={() => setOpenJoinDialog(true)}
              sx={{ textTransform: "none", borderRadius: 1.5 }}
            >
              Join Group with Invite Code
            </Button>
            <Divider />
            <Stack
              spacing={3}
              sx={{
                flexGrow: 1,
                minHeight: 0,
                overflowY: "auto",
                overflowX: "hidden",
                height: "100%",
                touchAction: "pan-y",
                overscrollBehaviorY: "contain",
              }}
            >
              <SimpleBarStyle timeout={500} clickOnTrack={false}>
                {allGroups.length === 0 ? (
                  <Stack
                    spacing={1.5}
                    alignItems="center"
                    justifyContent="center"
                    sx={{ py: 6, px: 2, textAlign: "center" }}
                  >
                    <Users
                      size={44}
                      color={theme.palette.primary.main}
                      style={{ opacity: 0.65 }}
                    />
                    <Typography variant="subtitle2" fontWeight={700}>
                      No groups created yet
                    </Typography>
                    <Typography variant="caption" color="text.secondary">
                      Tap "Create New Group" above to start a group with your friends.
                    </Typography>
                    <Button
                      size="small"
                      variant="outlined"
                      startIcon={<Plus size={16} />}
                      onClick={() => setOpenDialog(true)}
                      sx={{ mt: 1, textTransform: "none", borderRadius: 2 }}
                    >
                      Create New Group
                    </Button>
                  </Stack>
                ) : (
                  <Stack spacing={2}>
                    {pinnedGroups.length > 0 && (
                      <>
                        <Typography variant="subtitle2" sx={{ color: "#676667" }}>
                          Pinned
                        </Typography>
                        {pinnedGroups.map((el) => (
                          <Box key={el.id} onClick={() => setActiveGroupId(el.id || el._id)}>
                            <ChatElement {...el} isGroup />
                          </Box>
                        ))}
                      </>
                    )}

                    <Typography
                      variant="subtitle2"
                      sx={{ color: "#676667", pt: pinnedGroups.length > 0 ? 1 : 0 }}
                    >
                      All Groups
                    </Typography>
                    {unpinnedGroups.map((el) => (
                      <Box key={el.id} onClick={() => setActiveGroupId(el.id || el._id)}>
                        <ChatElement {...el} isGroup />
                      </Box>
                    ))}
                  </Stack>
                )}
              </SimpleBarStyle>
            </Stack>
          </Stack>
        </Box>
        )}

        {/* RIGHT - GROUP CONVERSATION */}
        {(activeGroupId || isDesktop) && (
          <Box sx={{ flex: 1, minWidth: 0, height: "100%", minHeight: 0 }}>
            {activeGroupId ? (
              <GroupConversation
                groupId={activeGroupId}
                onBack={() => setActiveGroupId(null)}
                onGroupDeleted={() => fetchGroupsFromServer()}
              />
            ) : (
              <Stack alignItems="center" justifyContent="center" sx={{ height: "100%", p: 3 }} spacing={1.5}>
                <Users size={56} color={theme.palette.primary.main} style={{ opacity: 0.6 }} />
                <Typography variant="h6" fontWeight={700}>Select a group to start chatting</Typography>
                <Typography variant="body2" color="text.secondary" textAlign="center" maxWidth={340}>
                  Real-time messaging, polls, @mentions, admin roles, invite links, and group calls are now live.
                </Typography>
              </Stack>
            )}
          </Box>
        )}
      </Stack>
      {openDialog && (
        <CreateGroup open={openDialog} handleClose={handleCloseDailog} />
      )}
      <Dialog open={openJoinDialog} onClose={() => setOpenJoinDialog(false)} fullWidth maxWidth="xs">
        <DialogTitle>Join Group via Invite Code</DialogTitle>
        <DialogContent>
          <TextField
            autoFocus
            fullWidth
            size="small"
            label="Invite Code"
            placeholder="Paste invite code..."
            value={inviteCode}
            onChange={(e) => setInviteCode(e.target.value)}
            sx={{ mt: 1 }}
          />
        </DialogContent>
        <DialogActions>
          <Button onClick={() => setOpenJoinDialog(false)}>Cancel</Button>
          <Button variant="contained" onClick={handleJoinByInvite} disabled={!inviteCode.trim()}>
            Join Group
          </Button>
        </DialogActions>
      </Dialog>
    </>
  );
};

export default Group;
