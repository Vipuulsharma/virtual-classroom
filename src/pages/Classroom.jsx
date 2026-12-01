import {
  useEffect,
  useRef,
  useState,
  useCallback,
  useMemo
} from "react";
import {
  useLocation,
  useNavigate,
  useParams,
  Link
} from "react-router-dom";
import { io } from "socket.io-client";
import axios from "axios";
import {
  getApiBaseUrl,
  getSocketServerUrl,
  checkBackendHealth
} from "../utils/apiConfig";
import BackendConfigModal from "../components/BackendConfigModal";
import TrustStatusBadge from "../components/TrustStatusBadge";
import StepUpVerificationModal from "../components/StepUpVerificationModal";
import PrivacyConsentBanner from "../components/PrivacyConsentBanner";
import ClassroomChatPanel from "../components/ClassroomChatPanel";
import ClassroomFilePanel from "../components/ClassroomFilePanel";
import ExamModeModal from "../components/ExamModeModal";
import TeacherTrustDashboard from "../components/TeacherTrustDashboard";
import NetworkDiagnosticsModal from "../components/NetworkDiagnosticsModal";
import AuditTrailModal from "../components/AuditTrailModal";
import { AdaptiveQualityManager } from "../utils/adaptiveQualityManager";
import {
  IconMic,
  IconMicOff,
  IconVideo,
  IconVideoOff,
  IconScreenShare,
  IconChat,
  IconFolder,
  IconExam,
  IconShield,
  IconUsers,
  IconPhoneOff,
  IconCopy,
  IconCheck,
  IconX,
  IconUserX,
  IconUser,
  IconLock,
  IconArrowRight,
  IconFileText,
  IconClock,
  IconServer,
  IconZap
} from "../components/ModernIcons";


const ICE_SERVERS = {
  iceServers: [
    { urls: "stun:stun.l.google.com:19302" },
    { urls: "stun:global.stun.twilio.com:3478" }
  ]
};

// Persistent module-level MediaStream instance to avoid hardware restarts/reloads on component remounts
let persistentLocalStream = null;

export const stopPersistentStream = () => {
  if (persistentLocalStream) {
    try {
      persistentLocalStream.getTracks().forEach((track) => track.stop());
    } catch (e) {}
    persistentLocalStream = null;
  }
};

function Classroom() {
  const { classroomId } = useParams();
  const cleanClassroomId = (classroomId || "").trim().toUpperCase();
  const location = useLocation();
  const navigate = useNavigate();

  const currentUser = useMemo(() => {
    try {
      const rawUser = localStorage.getItem("user");
      return rawUser ? JSON.parse(rawUser) : null;
    } catch (e) {
      return null;
    }
  }, []);

  const currentUserId = currentUser?.id || currentUser?._id || "";
  const role = location.state?.role || currentUser?.role || "student";
  const userName = location.state?.userName || currentUser?.name || (role === "teacher" ? "Teacher" : "Student");
  const userEmail = location.state?.userEmail || currentUser?.email || "";
  const isTeacher = role === "teacher";

  // Admission Status: 'admitted' | 'waiting' | 'rejected'
  const [admissionStatus, setAdmissionStatus] = useState(isTeacher ? "admitted" : "waiting");
  const [rejectionReason, setRejectionReason] = useState("");

  // Backend Modal & Server Online Status
  const [isBackendModalOpen, setIsBackendModalOpen] = useState(false);
  const [serverOnline, setServerOnline] = useState(null);

  // Video & Stream Refs
  const localVideoRef = useRef(null);
  const localStreamRef = useRef(persistentLocalStream);

  // Reliable stable ref callback: attaches stream immediately when <video> mounts and avoids reloads
  const handleLocalVideoRef = useCallback((node) => {
    localVideoRef.current = node;
    const stream = isSharingScreenRef.current && screenStreamRef.current
      ? screenStreamRef.current
      : (localStreamRef.current || persistentLocalStream);
    if (node && stream) {
      if (node.srcObject !== stream) {
        node.srcObject = stream;
        node.play().catch(() => {});
      }
    }
  }, []);

  // Sockets & WebRTC Peers
  const socketRef = useRef(null);
  const broadcastChannelRef = useRef(null);
  const peerConnectionsRef = useRef({});
  const [remoteStreams, setRemoteStreams] = useState({});
  const [remoteUserData, setRemoteUserData] = useState({});
  const remoteUserDataRef = useRef({});
  const [studentSearchQuery, setStudentSearchQuery] = useState("");

  // Teacher Management State
  const [waitingStudents, setWaitingStudents] = useState([]);
  const [latestKnocker, setLatestKnocker] = useState(null);
  const [showHostPanel, setShowHostPanel] = useState(false);
  const [hostPanelTab, setHostPanelTab] = useState("waiting"); // 'waiting' | 'active' | 'settings'
  const [showLeaveConfirmModal, setShowLeaveConfirmModal] = useState(false);
  const [classroomSettings, setClassroomSettings] = useState({
    allowStudentChat: true,
    allowStudentScreenShare: false,
    isLocked: false
  });
  const [isFullscreenVideo, setIsFullscreenVideo] = useState(false);
  const [showMobileHeaderDetails, setShowMobileHeaderDetails] = useState(false);

  // Ref tracking already admitted student keys so teacher never receives duplicate knocking alerts
  const admittedStudentsRef = useRef(new Set());
  const executeStudentKnockRef = useRef(null);
  const stopScreenShareRef = useRef(null);

  // Device Controls
  const [micEnabled, setMicEnabled] = useState(true);
  const [cameraEnabled, setCameraEnabled] = useState(true);
  const [handRaised, setHandRaised] = useState(false);
  const [cameraFacingMode, setCameraFacingMode] = useState("user");
  const [hasMultipleCameras, setHasMultipleCameras] = useState(false);
  const [pinnedSocketId, setPinnedSocketId] = useState(null);
  const [activePresenter, setActivePresenter] = useState(null); // { socketId, userName, role }
  const [showMobilePresentModal, setShowMobilePresentModal] = useState(false);
  const [status, setStatus] = useState("Connecting to secure classroom...");
  const [toastMessage, setToastMessage] = useState("");

  const micEnabledRef = useRef(true);
  const cameraEnabledRef = useRef(true);
  const handRaisedRef = useRef(false);
  const mobileCanvasCleanupRef = useRef(null);

  // Adaptive SFU & Network Diagnostics
  const qualityManagerRef = useRef(null);
  const [diagnosticsOpen, setDiagnosticsOpen] = useState(false);

  // Auto-dismiss toast
  const showToast = (msg) => {
    setToastMessage(msg);
    setTimeout(() => setToastMessage(""), 4500);
  };

  // Initialize Adaptive SFU Quality Controller
  useEffect(() => {
    qualityManagerRef.current = new AdaptiveQualityManager(null, {
      onQualityChange: ({ oldLayer, newLayer }) => {
        showToast(`⚡ Adaptive SFU: Stream quality adjusted to ${newLayer}`);
      }
    });
    qualityManagerRef.current.start();
    return () => {
      qualityManagerRef.current?.stop();
    };
  }, []);

  // ===================================
  // CONTINUOUS TRUST ZERO-TRUST ARCHITECTURE STATE
  // ===================================
  const [trustScore, setTrustScore] = useState(isTeacher ? 100 : 80);
  const [capabilities, setCapabilities] = useState({
    lecture: { allowed: true, status: "ALLOW", threshold: 20 },
    chat: { allowed: true, status: "ALLOW", threshold: 40 },
    mic_camera: { allowed: true, status: "ALLOW", threshold: 50 },
    screen_share: { allowed: isTeacher, status: isTeacher ? "ALLOW" : "ALLOW", threshold: 70 },
    download: { allowed: isTeacher, status: isTeacher ? "ALLOW" : "ALLOW", threshold: 75 },
    exam_submit: { allowed: isTeacher, status: isTeacher ? "ALLOW" : "ALLOW", threshold: 85 }
  });
  const [policies, setPolicies] = useState({});
  const [latestReason, setLatestReason] = useState("");
  const [threatLevel, setThreatLevel] = useState("NORMAL");
  const [anomalyScore, setAnomalyScore] = useState(0);
  const [threatAlerts, setThreatAlerts] = useState([]);
  const [classroomTrustSummary, setClassroomTrustSummary] = useState([]);

  // Panels & Modals State
  const [chatOpen, setChatOpen] = useState(false);
  const [chatMessages, setChatMessages] = useState([]);
  const [filesOpen, setFilesOpen] = useState(false);
  const [classroomResources, setClassroomResources] = useState([
    {
      id: "res_001",
      name: "Lecture-04-Zero-Trust-Architecture.pdf",
      size: "2.8 MB",
      type: "pdf",
      category: "Lecture Slides",
      uploader: "Instructor",
      uploaderRole: "teacher",
      uploadedAt: new Date(Date.now() - 3600000).toISOString()
    },
    {
      id: "res_002",
      name: "Continuous-Trust-Algorithm-Notes.docx",
      size: "1.4 MB",
      type: "doc",
      category: "Notes",
      uploader: "Instructor",
      uploaderRole: "teacher",
      uploadedAt: new Date(Date.now() - 1800000).toISOString()
    },
    {
      id: "res_003",
      name: "Assignment-3-Security-Code-Starter.zip",
      size: "5.2 MB",
      type: "zip",
      category: "Code Starter",
      uploader: "Instructor",
      uploaderRole: "teacher",
      uploadedAt: new Date(Date.now() - 900000).toISOString()
    }
  ]);
  const [examModalOpen, setExamModalOpen] = useState(false);
  const [activeExam, setActiveExam] = useState(null);
  const [examSubmissions, setExamSubmissions] = useState([]);
  const [myExamSubmission, setMyExamSubmission] = useState(null);
  const [stepUpOpen, setStepUpOpen] = useState(false);
  const [stepUpReason, setStepUpReason] = useState("general");
  const [teacherTrustDrawerOpen, setTeacherTrustDrawerOpen] = useState(false);
  const [auditModalOpen, setAuditModalOpen] = useState(false);
  const [mySocketId, setMySocketId] = useState("");

  // Screen Share Stream Ref
  const screenStreamRef = useRef(null);
  const [isSharingScreen, setIsSharingScreen] = useState(false);
  const isSharingScreenRef = useRef(false);

  // Check backend server health on mount & wake up Render instance
  const checkHealth = useCallback(async () => {
    try {
      const res = await checkBackendHealth();
      setServerOnline(res.online);
    } catch (e) {
      setServerOnline(false);
    }
  }, []);

  useEffect(() => {
    checkHealth();
  }, [checkHealth]);

  // Dual-channel knock execution for student
  const executeStudentKnock = useCallback(async () => {
    if (isTeacher || admissionStatus === "admitted") return;

    const studentKey = userEmail ? userEmail.toLowerCase() : userName;
    try {
      const localAdmitted =
        localStorage.getItem(`vc_admitted_${cleanClassroomId}_${studentKey}`) ||
        (userEmail && localStorage.getItem(`vc_admitted_${cleanClassroomId}_${userEmail.toLowerCase()}`)) ||
        (userName && localStorage.getItem(`vc_admitted_${cleanClassroomId}_${userName}`));
      if (localAdmitted) {
        setAdmissionStatus("admitted");
        return;
      }
    } catch (e) {}

    // 1. WebSocket Knock
    if (socketRef.current && socketRef.current.connected) {
      socketRef.current.emit("join-classroom", {
        classroomId: cleanClassroomId,
        role: "student",
        userName,
        userEmail,
        userId: currentUser?.id || currentUser?._id || ""
      });
    }

    // 2. HTTP Knock Fallback
    const backend = getApiBaseUrl();
    if (backend) {
      try {
        await axios.post(
          `${backend}/api/classrooms/${cleanClassroomId}/knock`,
          {
            classroomId: cleanClassroomId,
            userName,
            userEmail,
            userId: currentUser?.id || currentUser?._id || "",
            socketId: socketRef.current?.id || ""
          },
          { timeout: 4500 }
        );
      } catch (err) {
        console.warn("HTTP knock fallback notice:", err.message);
      }
    }

    // 3. LocalStorage registration for same-device/tab testing
    try {
      const existing = JSON.parse(localStorage.getItem(`vc_waiting_${cleanClassroomId}`) || "[]");
      const record = {
        socketId: socketRef.current?.id || `local_${Date.now()}`,
        userName,
        userEmail,
        userId: currentUser?.id || currentUser?._id || "",
        joinedAt: new Date().toISOString(),
        status: "waiting"
      };
      const filtered = existing.filter((s) => (userEmail && s.userEmail === userEmail) ? false : (s.userName !== userName));
      filtered.push(record);
      localStorage.setItem(`vc_waiting_${cleanClassroomId}`, JSON.stringify(filtered));
    } catch (e) {}

    // 4. Cross-tab BroadcastChannel
    if (broadcastChannelRef.current) {
      broadcastChannelRef.current.postMessage({
        type: "student-knocking",
        student: {
          socketId: socketRef.current?.id || `local_${Date.now()}`,
          userName,
          userEmail,
          userId: currentUser?.id || ""
        }
      });
    }
  }, [cleanClassroomId, isTeacher, userName, userEmail, currentUser]);

  // Cross-tab Synchronization (Native BroadcastChannel fallback)
  useEffect(() => {
    try {
      if (typeof window !== "undefined" && window.BroadcastChannel) {
        const ch = new BroadcastChannel(`vc_room_${cleanClassroomId}`);
        broadcastChannelRef.current = ch;
        ch.onmessage = (event) => {
          const data = event.data;
          if (!data) return;

          if (isTeacher && data.type === "student-knocking") {
            setLatestKnocker(data.student);
            setWaitingStudents((prev) => {
              const filtered = prev.filter((s) => s.socketId !== data.student.socketId);
              return [...filtered, data.student];
            });
            showToast(`🔔 ${data.student.userName} is requesting to join the class!`);
          }

          if (!isTeacher && (data.type === "admission-accepted" || data.type === "admission-accepted-all")) {
            if (
              data.type === "admission-accepted-all" ||
              data.studentId === socketRef.current?.id ||
              (data.studentEmail && data.studentEmail.toLowerCase() === (userEmail || "").toLowerCase()) ||
              data.studentName === userName
            ) {
              setAdmissionStatus("admitted");
              showToast("🎉 The Teacher has admitted you into the classroom!");
            }
          }
        };

        return () => {
          ch.close();
        };
      }
    } catch (e) {
      console.warn("BroadcastChannel error:", e);
    }
  }, [cleanClassroomId, isTeacher, userEmail, userName]);

  // Socket Connection & Event Handling
  const connectSocket = useCallback((force = false) => {
    if (!force && socketRef.current && (socketRef.current.connected || socketRef.current.active)) return;

    if (socketRef.current) {
      try {
        socketRef.current.disconnect();
      } catch (e) {}
      socketRef.current = null;
    }

    const socketUrl = getSocketServerUrl();
    if (!socketUrl) {
      console.warn("Classroom: No socket server URL configured.");
      setStatus(isTeacher ? "Session live (Host - Offline Mode)" : "In Waiting Room (Local)");
      return;
    }

    const socket = io(socketUrl, {
      transports: ["polling", "websocket"],
      timeout: 15000,
      reconnectionAttempts: 20,
      reconnectionDelay: 2500
    });
    socketRef.current = socket;

    socket.on("connect", () => {
      console.log("Socket connected:", socket.id);
      setMySocketId(socket.id || "");
      setServerOnline(true);

      socket.emit("join-classroom", {
        classroomId: cleanClassroomId,
        role,
        userName,
        userEmail,
        userId: currentUserId,
        micEnabled: micEnabledRef.current,
        cameraEnabled: cameraEnabledRef.current,
        handRaised: handRaisedRef.current
      });

      setStatus(isTeacher ? "Session live (Host)" : "Connected. In Waiting Room...");

      // If student, trigger dual knock
      if (!isTeacher) {
        executeStudentKnockRef.current?.();
      }

      // Fetch active classroom exam & resources
      socket.emit("get-classroom-exam");
      socket.emit("get-classroom-resources");

      // Single active session enforcement listener
      socket.on("unauthorized-session-detected", (data) => {
        alert(`🚨 Security Alert: ${data.reason || "Duplicate login detected. Session terminated."}`);
        navigate("/login");
      });
    });

    socket.on("connect_error", (err) => {
      console.warn("Classroom socket connecting / fallback:", err.message);
      setServerOnline(false);
      setStatus(isTeacher ? "Session live (Host - Fallback Sync Active)" : "Waiting Room (Fallback Sync Active)");
      if (!isTeacher) {
        executeStudentKnockRef.current?.();
      }
    });

    // ===================================
    // WAITING ROOM & ADMISSION HANDLERS
    // ===================================

    socket.on("waiting-for-admission", (data) => {
      setAdmissionStatus((prev) => {
        // Never demote a student who has already been admitted
        if (prev === "admitted") return "admitted";
        const studentKey = userEmail ? userEmail.toLowerCase() : userName;
        const localAdmitted =
          localStorage.getItem(`vc_admitted_${cleanClassroomId}_${studentKey}`) ||
          (userEmail && localStorage.getItem(`vc_admitted_${cleanClassroomId}_${userEmail.toLowerCase()}`)) ||
          (userName && localStorage.getItem(`vc_admitted_${cleanClassroomId}_${userName}`));
        if (localAdmitted) return "admitted";
        return "waiting";
      });
      setStatus(data.message || "Waiting for Teacher to admit you...");
    });

    socket.on("student-knocking", ({ student }) => {
      if (isTeacher && student) {
        const sKey = student.userEmail ? student.userEmail.toLowerCase() : (student.userId || student.socketId);
        if (admittedStudentsRef.current.has(sKey) || admittedStudentsRef.current.has(student.socketId)) {
          return;
        }
        setLatestKnocker(student);
        setWaitingStudents((prev) => {
          const filtered = prev.filter((s) => s.socketId !== student.socketId && (!student.userEmail || s.userEmail !== student.userEmail));
          return [...filtered, student];
        });
        showToast(`🔔 ${student.userName} is requesting to join the class!`);
      }
    });

    socket.on("waiting-list-update", ({ waitingStudents: list }) => {
      if (isTeacher) {
        const validList = (list || []).filter((s) => {
          const sKey = s.userEmail ? s.userEmail.toLowerCase() : (s.userId || s.socketId);
          return !admittedStudentsRef.current.has(sKey) && !admittedStudentsRef.current.has(s.socketId);
        });
        setWaitingStudents(validList);
        if (validList.length > 0) {
          setLatestKnocker((prev) => {
            if (!prev || !validList.some((s) => s.socketId === prev.socketId || (s.userEmail && prev.userEmail && s.userEmail.toLowerCase() === prev.userEmail.toLowerCase()))) {
              return validList[validList.length - 1];
            }
            return prev;
          });
        } else {
          setLatestKnocker(null);
        }
      }
    });

    socket.on("admission-accepted", ({ message }) => {
      setAdmissionStatus("admitted");
      showToast(message || "🎉 You have been admitted into the class!");
      setStatus("Connected to classroom");
    });

    socket.on("admission-rejected", ({ reason }) => {
      setAdmissionStatus("rejected");
      setRejectionReason(reason || "The teacher declined your admission request.");
      setTimeout(() => {
        navigate("/student-dashboard");
      }, 4000);
    });

    socket.on("kicked-from-class", ({ message }) => {
      stopPersistentStream();
      localStreamRef.current = null;
      alert(message || "You have been removed from the classroom by the teacher.");
      navigate(isTeacher ? "/teacher-dashboard" : "/student-dashboard");
    });

    // ===================================
    // REMOTE HOST MODERATION CONTROLS
    // ===================================

    socket.on("force-mic-state", ({ mute }) => {
      if (localStreamRef.current) {
        const audioTrack = localStreamRef.current.getAudioTracks()[0];
        if (audioTrack) {
          audioTrack.enabled = !mute;
        }
      }
      micEnabledRef.current = !mute;
      setMicEnabled(!mute);
      socket.emit("media-state-changed", { micEnabled: !mute });
      showToast(mute ? "🔇 The teacher has muted your microphone" : "🎤 The teacher has enabled your microphone");
    });

    socket.on("force-camera-state", ({ videoOff }) => {
      if (localStreamRef.current) {
        const videoTrack = localStreamRef.current.getVideoTracks()[0];
        if (videoTrack) {
          videoTrack.enabled = !videoOff;
        }
      }
      cameraEnabledRef.current = !videoOff;
      setCameraEnabled(!videoOff);
      socket.emit("media-state-changed", { cameraEnabled: !videoOff });
      showToast(videoOff ? "🚫 The teacher has turned off your camera" : "📹 The teacher has enabled your camera");
    });

    socket.on("force-hand-lowered", () => {
      handRaisedRef.current = false;
      setHandRaised(false);
      showToast("✋ The teacher lowered your raised hand");
    });

    socket.on("force-stop-screen-share", ({ reason }) => {
      stopScreenShareRef.current?.(true);
      showToast(reason || "🔒 Screen sharing was stopped by the host.");
    });

    socket.on("participant-media-state-changed", ({ socketId: pSocketId, userName: pName, micEnabled: pMic, cameraEnabled: pCam, handRaised: pHand }) => {
      if (!pSocketId) return;
      setRemoteUserData((prev) => {
        const existing = prev[pSocketId];
        if (!existing) return prev;
        return {
          ...prev,
          [pSocketId]: {
            ...existing,
            ...(typeof pMic === "boolean" ? { micEnabled: pMic } : {}),
            ...(typeof pCam === "boolean" ? { cameraEnabled: pCam } : {}),
            ...(typeof pHand === "boolean" ? { handRaised: pHand } : {})
          }
        };
      });
      if (isTeacher && pHand === true) {
        showToast(`✋ ${pName || "Student"} raised their hand!`);
      }
    });

    // ===================================
    // WEBRTC SIGNALING
    // ===================================

    socket.on("existing-users", async ({ users }) => {
      const validUsers = isTeacher ? users : (users || []).filter((u) => u.role === "teacher");
      for (const user of validUsers) {
        setRemoteUserData((prev) => ({
          ...prev,
          [user.socketId]: {
            role: user.role,
            userName: user.userName,
            micEnabled: user.micEnabled !== false,
            cameraEnabled: user.cameraEnabled !== false,
            handRaised: Boolean(user.handRaised)
          }
        }));
        await createOffer(user.socketId);
      }
    });

    socket.on("user-joined", ({ socketId, role: participantRole, userName: participantName, userEmail: participantEmail, micEnabled: pMic, cameraEnabled: pCam, handRaised: pHand }) => {
      if (!isTeacher && participantRole !== "teacher") {
        return;
      }
      if (participantRole !== "teacher" && socketId) {
        admittedStudentsRef.current.add(socketId);
        if (participantEmail) admittedStudentsRef.current.add(participantEmail.toLowerCase());
      }
      setRemoteUserData((prev) => ({
        ...prev,
        [socketId]: {
          role: participantRole,
          userName: participantName || (participantRole === "teacher" ? "Teacher" : "Student"),
          micEnabled: pMic !== false,
          cameraEnabled: pCam !== false,
          handRaised: Boolean(pHand)
        }
      }));
      setWaitingStudents((prev) => prev.filter((s) => s.socketId !== socketId && (!participantEmail || s.userEmail !== participantEmail)));
      setLatestKnocker((prev) => (prev?.socketId === socketId || (participantEmail && prev?.userEmail === participantEmail) ? null : prev));

      setStatus(isTeacher ? `${participantName || "Student"} joined` : "Teacher is present");
      if (isTeacher) {
        showToast(`🎉 ${participantName || "Student"} has joined the classroom!`);
      }
    });

    socket.on("offer", async ({ offer, sender }) => {
      await handleOffer(offer, sender);
    });

    socket.on("answer", async ({ answer, sender }) => {
      const peer = peerConnectionsRef.current[sender];
      if (peer) {
        await peer.setRemoteDescription(new RTCSessionDescription(answer));
      }
    });

    socket.on("ice-candidate", async ({ candidate, sender }) => {
      try {
        const peer = peerConnectionsRef.current[sender];
        if (peer && candidate) {
          await peer.addIceCandidate(new RTCIceCandidate(candidate));
        }
      } catch (err) {
        console.error("ICE Candidate error:", err);
      }
    });

    socket.on("user-left", ({ socketId, userName: leftUserName, role: leftRole }) => {
      const peer = peerConnectionsRef.current[socketId];
      if (peer) {
        peer.close();
        delete peerConnectionsRef.current[socketId];
      }
      setRemoteStreams((prev) => {
        const updated = { ...prev };
        delete updated[socketId];
        return updated;
      });
      setActivePresenter((prev) => (prev?.socketId === socketId ? null : prev));
      setPinnedSocketId((prev) => (prev === socketId ? null : prev));
      setRemoteUserData((prev) => {
        const userObj = prev[socketId];
        const displayName = leftUserName || userObj?.userName || (leftRole === "teacher" ? "Teacher" : "Student");
        if (isTeacher) {
          showToast(`👋 ${displayName} (${leftRole || userObj?.role || "student"}) has left the classroom.`);
        } else if (leftRole === "teacher" || userObj?.role === "teacher") {
          showToast("👨‍🏫 The Teacher has left the classroom.");
        }
        const updated = { ...prev };
        delete updated[socketId];
        return updated;
      });
    });

    socket.on("class-ended-by-teacher", ({ message }) => {
      stopPersistentStream();
      alert(message || "The teacher has ended this classroom session for everyone.");
      navigate("/student-dashboard");
    });

    socket.on("classroom-settings-updated", (newSettings) => {
      setClassroomSettings((prev) => ({ ...prev, ...newSettings }));
      if (newSettings.allowStudentChat === false && !isTeacher) {
        showToast("ℹ️ Teacher has disabled chat for students.");
      } else if (newSettings.allowStudentChat === true && !isTeacher) {
        showToast("💬 Teacher has enabled chat for students.");
      }
      if (newSettings.allowStudentScreenShare === false && !isTeacher) {
        showToast("🔒 Teacher has restricted screen sharing to host only.");
      }
    });

    // ===================================
    // CONTINUOUS TRUST SOCKET LISTENERS
    // ===================================

    socket.on("trust-session-ready", ({ trustScore: initialScore, capabilities: initialCaps, policies: initialPols }) => {
      if (initialScore !== undefined) setTrustScore(initialScore);
      if (initialCaps) setCapabilities(initialCaps);
      if (initialPols) setPolicies(initialPols);
    });

    socket.on("trust-score-updated", ({ trustScore: newScore, delta, capabilities: newCaps, policies: newPols, reason, threatLevel: tl, anomalyScore: ascore }) => {
      if (newScore !== undefined) setTrustScore(newScore);
      if (newCaps) setCapabilities(newCaps);
      if (newPols) setPolicies(newPols);
      if (reason) setLatestReason(reason);
      if (tl) setThreatLevel(tl);
      if (ascore !== undefined) setAnomalyScore(ascore);
      showToast(`🛡️ Trust Score: ${newScore} (${delta >= 0 ? "+" + delta : delta})`);
    });

    socket.on("classroom-trust-summary", ({ summary }) => {
      setClassroomTrustSummary(summary || []);
    });

    socket.on("threat-alert", ({ studentName, threatLevel: tl, threatPenalty, reasonCodes }) => {
      if (isTeacher) {
        setThreatAlerts((prev) => [{ studentName, threatLevel: tl, threatPenalty, reasonCodes, timestamp: Date.now() }, ...prev]);
        showToast(`🚨 AI Threat: ${studentName} (${tl}) - ${reasonCodes?.join(", ")}`);
      }
    });

    socket.on("policy-enforced", ({ capability, reason }) => {
      showToast(`⚠️ Policy Enforced: ${reason}`);
      if (capability === "screen_share") {
        if (screenStreamRef.current) {
          screenStreamRef.current.getTracks().forEach((t) => t.stop());
          screenStreamRef.current = null;
        }
        setIsSharingScreen(false);
      }
      if (capability === "mic_camera") {
        setMicEnabled(false);
      }
    });

    socket.on("classroom-chat-message", (msg) => {
      setChatMessages((prev) => [...prev, msg]);
    });

    socket.on("participant-screen-share-changed", ({ socketId: sharerId, userName: sharerName, role: sharerRole, isSharing }) => {
      if (isSharing) {
        setActivePresenter({ socketId: sharerId, userName: sharerName || "Presenter", role: sharerRole });
        if (sharerId !== socket.id) {
          showToast(`🖥️ ${sharerName || "Presenter"} is presenting their screen`);
        }
      } else {
        setActivePresenter((prev) => (!prev || prev.socketId === sharerId ? null : prev));
        if (sharerId !== socket.id) {
          showToast(`🖥️ ${sharerName || "Presenter"} stopped presenting`);
        }
      }
    });

    socket.on("capability-denied", ({ capability, message }) => {
      showToast(`🚫 ${message}`);
      setStepUpReason(capability);
      setStepUpOpen(true);
    });

    // Classroom Resources Listeners
    socket.on("classroom-resources-list", ({ files }) => {
      if (Array.isArray(files)) setClassroomResources(files);
    });

    socket.on("classroom-resource-added", ({ file, files }) => {
      if (Array.isArray(files)) {
        setClassroomResources(files);
      } else if (file) {
        setClassroomResources((prev) => [file, ...prev]);
      }
      showToast(`📁 New Classroom Material: ${file?.name || "Document"}`);
    });

    socket.on("classroom-resource-deleted", ({ fileId, files }) => {
      if (Array.isArray(files)) {
        setClassroomResources(files);
      } else {
        setClassroomResources((prev) => prev.filter((f) => f.id !== fileId));
      }
    });

    // Classroom Exam Listeners
    socket.on("classroom-exam-published", ({ exam, submissions }) => {
      setActiveExam(exam);
      if (Array.isArray(submissions)) setExamSubmissions(submissions);
      if (!isTeacher) {
        showToast(`📝 New Exam Published: ${exam?.title || "Exam"}`);
      }
    });

    socket.on("classroom-exam-state", ({ exam, submissions, mySubmission }) => {
      if (exam !== undefined) setActiveExam(exam);
      if (Array.isArray(submissions)) setExamSubmissions(submissions);
      if (mySubmission) setMyExamSubmission(mySubmission);
    });

    socket.on("student-exam-submitted", ({ newSubmission, submissions, message }) => {
      if (Array.isArray(submissions)) setExamSubmissions(submissions);
      if (isTeacher) {
        showToast(message || `🧑‍🎓 Student ${newSubmission?.studentName} submitted exam!`);
      }
    });

    socket.on("exam-submitted-success", ({ submission, message }) => {
      if (submission) setMyExamSubmission(submission);
      showToast(message || "Exam submission confirmed ✓");
    });

    socket.on("classroom-exam-closed", ({ message }) => {
      showToast(message || "Instructor has concluded the exam");
      setActiveExam((prev) => (prev ? { ...prev, isOpen: false } : null));
    });
  }, [cleanClassroomId, role, userName, userEmail, currentUserId, isTeacher, navigate]);

  // Listen to backend URL change event
  useEffect(() => {
    const handleUrlChange = () => {
      checkHealth();
      connectSocket(true);
    };
    window.addEventListener("vc_backend_url_changed", handleUrlChange);
    return () => window.removeEventListener("vc_backend_url_changed", handleUrlChange);
  }, [checkHealth, connectSocket]);

  // 1. Initialize Media Stream ONCE on mount (prevent camera restart / reload loop)
  useEffect(() => {
    let mounted = true;

    const detectCameras = async () => {
      try {
        if (navigator.mediaDevices?.enumerateDevices) {
          const devices = await navigator.mediaDevices.enumerateDevices();
          const videoInputs = devices.filter((d) => d.kind === "videoinput");
          if (mounted) setHasMultipleCameras(videoInputs.length > 1);
        }
      } catch (e) {}
    };

    const attachAndRenegotiate = async (stream) => {
      for (const [targetSocketId, peer] of Object.entries(peerConnectionsRef.current)) {
        const senders = peer.getSenders ? peer.getSenders() : [];
        let addedAny = false;
        stream.getTracks().forEach((track) => {
          // If sharing screen, don't overwrite the screen video track with camera video track
          if (track.kind === "video" && isSharingScreenRef.current && screenStreamRef.current) {
            return;
          }
          const alreadyAdded = senders.some((s) => s.track && s.track.id === track.id);
          const sameKindSender = senders.find((s) => s.track && s.track.kind === track.kind);
          if (!alreadyAdded) {
            if (sameKindSender) {
              sameKindSender.replaceTrack(track).catch(() => {});
            } else {
              try {
                peer.addTrack(track, stream);
                addedAny = true;
              } catch (e) {}
            }
          }
        });
        if (addedAny && socketRef.current && peer.signalingState === "stable") {
          try {
            const offer = await peer.createOffer();
            await peer.setLocalDescription(offer);
            socketRef.current.emit("offer", { offer, target: targetSocketId });
          } catch (e) {}
        }
      }
    };

    const startMedia = async () => {
      // Reuse existing active stream if available
      const existing = localStreamRef.current || persistentLocalStream;
      if (existing && existing.getTracks().some((t) => t.readyState === "live")) {
        localStreamRef.current = existing;
        persistentLocalStream = existing;
        if (localVideoRef.current && localVideoRef.current.srcObject !== existing) {
          localVideoRef.current.srcObject = existing;
          localVideoRef.current.play().catch(() => {});
        }
        detectCameras();
        return;
      }

      if (!navigator.mediaDevices?.getUserMedia) {
        setStatus("Camera/mic not supported in this browser.");
        return;
      }

      let stream = null;
      try {
        stream = await navigator.mediaDevices.getUserMedia({
          video: { facingMode: "user" },
          audio: true
        });
      } catch (primaryErr) {
        // Fallback: try audio-only or video-only if one device is missing or denied
        try {
          stream = await navigator.mediaDevices.getUserMedia({ audio: true });
          cameraEnabledRef.current = false;
          setCameraEnabled(false);
        } catch (audioErr) {
          try {
            stream = await navigator.mediaDevices.getUserMedia({ video: true });
            micEnabledRef.current = false;
            setMicEnabled(false);
          } catch (videoErr) {
            console.error("Camera/Mic error:", primaryErr);
            setStatus("Camera/mic permission needed. You can still listen & chat.");
            micEnabledRef.current = false;
            cameraEnabledRef.current = false;
            setMicEnabled(false);
            setCameraEnabled(false);
            return;
          }
        }
      }

      if (!mounted) {
        stream.getTracks().forEach((track) => track.stop());
        return;
      }

      localStreamRef.current = stream;
      persistentLocalStream = stream;

      const hasAudio = stream.getAudioTracks().length > 0;
      const hasVideo = stream.getVideoTracks().length > 0;
      micEnabledRef.current = hasAudio;
      cameraEnabledRef.current = hasVideo;
      setMicEnabled(hasAudio);
      setCameraEnabled(hasVideo);

      if (socketRef.current?.connected) {
        socketRef.current.emit("media-state-changed", {
          micEnabled: hasAudio,
          cameraEnabled: hasVideo
        });
      }

      if (localVideoRef.current && !isSharingScreenRef.current) {
        localVideoRef.current.srcObject = stream;
        localVideoRef.current.play().catch(() => {});
      }

      detectCameras();
      await attachAndRenegotiate(stream);
    };

    startMedia();

    return () => {
      mounted = false;
      // Do not stop hardware tracks on React remounts/StrictMode cycles
      // Tracks are stopped on explicit leave / exit
    };
  }, []);

  // 2. Attach local stream to video element whenever video element appears or admission status changes
  useEffect(() => {
    const stream = isSharingScreenRef.current && screenStreamRef.current
      ? screenStreamRef.current
      : (localStreamRef.current || persistentLocalStream);
    if (localVideoRef.current && stream) {
      if (localVideoRef.current.srcObject !== stream) {
        localVideoRef.current.srcObject = stream;
        localVideoRef.current.play().catch(() => {});
      }
    }
    // If student was admitted via HTTP poll / BroadcastChannel, ensure socket syncs room & WebRTC
    if (!isTeacher && admissionStatus === "admitted" && socketRef.current?.connected) {
      socketRef.current.emit("join-classroom", {
        classroomId: cleanClassroomId,
        role,
        userName,
        userEmail,
        userId: currentUserId,
        micEnabled: micEnabledRef.current,
        cameraEnabled: cameraEnabledRef.current,
        handRaised: handRaisedRef.current
      });
    }
  }, [admissionStatus, isSharingScreen, isTeacher, cleanClassroomId, role, userName, userEmail, currentUserId]);

  // 3. Connect socket on mount and cleanup only on unmount
  useEffect(() => {
    connectSocket();

    return () => {
      Object.values(peerConnectionsRef.current).forEach((peer) => {
        try { peer.close(); } catch (e) {}
      });
      peerConnectionsRef.current = {};
      if (socketRef.current) {
        try { socketRef.current.disconnect(); } catch (e) {}
        socketRef.current = null;
      }
    };
  }, [cleanClassroomId]);

  // ===================================
  // DUAL-CHANNEL POLLING LOOPS
  // ===================================

  // 1. Student Active Admission Status Polling
  useEffect(() => {
    if (isTeacher || admissionStatus === "admitted") return;

    // Immediately trigger student knock once
    executeStudentKnock();

    let isAdmittedHandled = false;

    const checkStudentStatus = async () => {
      if (isAdmittedHandled) return;

      // Check 1: localStorage for admission
      try {
        const studentKey = userEmail ? userEmail.toLowerCase() : userName;
        const localAdmitted =
          localStorage.getItem(`vc_admitted_${cleanClassroomId}_${studentKey}`) ||
          localStorage.getItem(`vc_admitted_${cleanClassroomId}_${userEmail}`) ||
          localStorage.getItem(`vc_admitted_${cleanClassroomId}_${userName}`);

        if (localAdmitted) {
          isAdmittedHandled = true;
          setAdmissionStatus("admitted");
          showToast("🎉 The Teacher has admitted you into the classroom!");
          return;
        }

        const localRejected = localStorage.getItem(`vc_rejected_${cleanClassroomId}_${studentKey}`);
        if (localRejected) {
          isAdmittedHandled = true;
          setAdmissionStatus("rejected");
          setRejectionReason("The teacher declined your admission request.");
          return;
        }
      } catch (e) {}

      // Check 2: HTTP status on backend
      const backend = getApiBaseUrl();
      if (backend) {
        try {
          const res = await axios.get(`${backend}/api/classrooms/${cleanClassroomId}/student-status`, {
            params: {
              email: userEmail,
              userId: currentUserId,
              socketId: socketRef.current?.id || "",
              userName
            },
            timeout: 3000
          });

          if (res.data?.status === "admitted") {
            isAdmittedHandled = true;
            setAdmissionStatus("admitted");
            showToast("🎉 The Teacher has admitted you into the classroom!");
          } else if (res.data?.status === "rejected") {
            isAdmittedHandled = true;
            setAdmissionStatus("rejected");
            setRejectionReason(res.data?.reason || "The teacher declined your admission request.");
          }
        } catch (e) {}
      }
    };

    const interval = setInterval(checkStudentStatus, 2500);
    return () => clearInterval(interval);
  }, [cleanClassroomId, isTeacher, admissionStatus, userEmail, userName, currentUserId, executeStudentKnock]);

  // Keep remoteUserDataRef synced so polling loops don't restart on every participant update
  useEffect(() => {
    remoteUserDataRef.current = remoteUserData;
  }, [remoteUserData]);

  // 2. Teacher Active Waiting List Polling
  useEffect(() => {
    if (!isTeacher) return;

    const pollWaitingStudents = async () => {
      let combined = [];

      // 1. LocalStorage sync
      try {
        const localRaw = localStorage.getItem(`vc_waiting_${cleanClassroomId}`);
        if (localRaw) {
          const list = JSON.parse(localRaw);
          if (Array.isArray(list)) {
            list.forEach((item) => {
              if (item && item.userName) {
                combined.push(item);
              }
            });
          }
        }
      } catch (e) {}

      // 2. HTTP waiting list sync
      const backend = getApiBaseUrl();
      if (backend) {
        try {
          const res = await axios.get(`${backend}/api/classrooms/${cleanClassroomId}/waiting-list`, { timeout: 3000 });
          if (res.data?.success && Array.isArray(res.data.waitingStudents)) {
            res.data.waitingStudents.forEach((item) => {
              if (!combined.some((s) => s.socketId === item.socketId || (s.userEmail && item.userEmail && s.userEmail.toLowerCase() === item.userEmail.toLowerCase()))) {
                combined.push(item);
              }
            });
          }
        } catch (e) {}
      }

      // Filter out any already admitted students
      combined = combined.filter((s) => {
        const studentKey = s.userEmail ? s.userEmail.toLowerCase() : s.userName;
        const isAdmittedLocal =
          localStorage.getItem(`vc_admitted_${cleanClassroomId}_${studentKey}`) ||
          (s.userEmail && localStorage.getItem(`vc_admitted_${cleanClassroomId}_${s.userEmail.toLowerCase()}`));
        const isAdmittedRef =
          admittedStudentsRef.current.has(s.socketId) ||
          (s.userEmail && admittedStudentsRef.current.has(s.userEmail.toLowerCase())) ||
          (s.userId && admittedStudentsRef.current.has(s.userId));
        const isRemoteUser = remoteUserDataRef.current[s.socketId];
        return !isAdmittedLocal && !isAdmittedRef && !isRemoteUser;
      });

      setWaitingStudents((prev) => {
        if (prev.length === 0 && combined.length === 0) return prev;
        if (
          prev.length === combined.length &&
          prev.every((p, idx) => p.socketId === combined[idx]?.socketId && p.status === combined[idx]?.status)
        ) {
          return prev;
        }
        return combined;
      });

      if (combined.length > 0) {
        setLatestKnocker((prev) => {
          if (!prev || !combined.some((s) => s.socketId === prev.socketId || (s.userEmail && prev.userEmail && s.userEmail.toLowerCase() === prev.userEmail.toLowerCase()))) {
            return combined[combined.length - 1];
          }
          return prev;
        });
      } else {
        setLatestKnocker(null);
      }
    };

    const interval = setInterval(pollWaitingStudents, 3000);
    pollWaitingStudents();
    return () => clearInterval(interval);
  }, [cleanClassroomId, isTeacher]);

  // Peer Connection Setup
  const createPeerConnection = (targetSocketId) => {
    if (peerConnectionsRef.current[targetSocketId]) {
      return peerConnectionsRef.current[targetSocketId];
    }

    const peer = new RTCPeerConnection(ICE_SERVERS);
    peerConnectionsRef.current[targetSocketId] = peer;

    if (qualityManagerRef.current) {
      qualityManagerRef.current.setPeerConnection(peer);
    }

    // If screen sharing is active, send screen video track + mic audio track so late joiners see the presentation!
    if (isSharingScreenRef.current && screenStreamRef.current) {
      const screenVideoTrack = screenStreamRef.current.getVideoTracks()[0];
      if (screenVideoTrack) {
        peer.addTrack(screenVideoTrack, screenStreamRef.current);
      }
      if (localStreamRef.current) {
        localStreamRef.current.getAudioTracks().forEach((audioTrack) => {
          peer.addTrack(audioTrack, localStreamRef.current);
        });
      }
    } else if (localStreamRef.current) {
      localStreamRef.current.getTracks().forEach((track) => {
        peer.addTrack(track, localStreamRef.current);
      });
    }

    peer.onicecandidate = (event) => {
      if (event.candidate && socketRef.current) {
        socketRef.current.emit("ice-candidate", {
          candidate: event.candidate,
          target: targetSocketId
        });
      }
    };

    peer.ontrack = (event) => {
      const incomingStream = event.streams && event.streams[0]
        ? event.streams[0]
        : new MediaStream([event.track]);
      setRemoteStreams((prev) => ({
        ...prev,
        [targetSocketId]: incomingStream
      }));
    };

    return peer;
  };

  const createOffer = async (targetSocketId) => {
    const peer = createPeerConnection(targetSocketId);
    if (peer.signalingState !== "stable") return;
    const offer = await peer.createOffer();
    await peer.setLocalDescription(offer);

    if (socketRef.current) {
      socketRef.current.emit("offer", {
        offer,
        target: targetSocketId
      });
    }
  };

  const handleOffer = async (offer, senderSocketId) => {
    const peer = createPeerConnection(senderSocketId);
    if (peer.signalingState !== "stable") {
      try {
        await peer.setLocalDescription({ type: "rollback" });
      } catch (e) {}
    }
    await peer.setRemoteDescription(new RTCSessionDescription(offer));
    const answer = await peer.createAnswer();
    await peer.setLocalDescription(answer);

    if (socketRef.current) {
      socketRef.current.emit("answer", {
        answer,
        target: senderSocketId
      });
    }
  };

  // Shared helper: replace video track across all peers, or addTrack + renegotiate if no video sender exists
  const syncVideoTrackToPeers = async (videoTrack, ownerStream) => {
    for (const [targetSocketId, peer] of Object.entries(peerConnectionsRef.current)) {
      const senders = peer.getSenders ? peer.getSenders() : [];
      const videoSender = senders.find((s) => s.track && s.track.kind === "video");
      if (videoSender) {
        await videoSender.replaceTrack(videoTrack).catch(() => {});
      } else if (videoTrack && ownerStream) {
        try {
          peer.addTrack(videoTrack, ownerStream);
          if (socketRef.current && peer.signalingState === "stable") {
            const offer = await peer.createOffer();
            await peer.setLocalDescription(offer);
            socketRef.current.emit("offer", { offer, target: targetSocketId });
          }
        } catch (e) {}
      }
    }
  };

  // Local Controls with Layer 5 Capability Checks
  const toggleMicrophone = () => {
    if (!isTeacher && !micEnabled && trustScore < 50 && !capabilities.mic_camera?.allowed) {
      showToast("🔒 Microphone restricted: Continuous Trust score must be >= 50. Please Step-Up.");
      setStepUpReason("mic_camera");
      setStepUpOpen(true);
      return;
    }

    if (localStreamRef.current) {
      const audioTrack = localStreamRef.current.getAudioTracks()[0];
      if (audioTrack) {
        audioTrack.enabled = !audioTrack.enabled;
        micEnabledRef.current = audioTrack.enabled;
        setMicEnabled(audioTrack.enabled);
        if (socketRef.current?.connected) {
          socketRef.current.emit("media-state-changed", { micEnabled: audioTrack.enabled });
        }
      } else {
        showToast("🎤 No microphone track available");
      }
    }
  };

  const toggleCamera = () => {
    if (!isTeacher && !cameraEnabled && trustScore < 50 && !capabilities.mic_camera?.allowed) {
      showToast("🔒 Camera restricted: Continuous Trust score must be >= 50. Please Step-Up.");
      setStepUpReason("mic_camera");
      setStepUpOpen(true);
      return;
    }

    if (localStreamRef.current) {
      const videoTrack = localStreamRef.current.getVideoTracks()[0];
      if (videoTrack) {
        videoTrack.enabled = !videoTrack.enabled;
        cameraEnabledRef.current = videoTrack.enabled;
        setCameraEnabled(videoTrack.enabled);
        if (socketRef.current?.connected) {
          socketRef.current.emit("media-state-changed", { cameraEnabled: videoTrack.enabled });
        }
      } else {
        showToast("📹 No camera track available");
      }
    }
  };

  const toggleHandRaise = () => {
    const next = !handRaisedRef.current;
    handRaisedRef.current = next;
    setHandRaised(next);
    if (socketRef.current?.connected) {
      socketRef.current.emit("media-state-changed", { handRaised: next });
    }
    showToast(next ? "✋ Hand raised! The teacher has been notified." : "Hand lowered");
  };

  const switchCamera = async () => {
    if (isSharingScreenRef.current) {
      showToast("Stop presenting before switching camera.");
      return;
    }
    const nextFacing = cameraFacingMode === "user" ? "environment" : "user";
    try {
      let newStream = null;
      try {
        newStream = await navigator.mediaDevices.getUserMedia({
          video: { facingMode: { exact: nextFacing } }
        });
      } catch (e) {
        newStream = await navigator.mediaDevices.getUserMedia({
          video: { facingMode: nextFacing }
        });
      }

      const newVideoTrack = newStream.getVideoTracks()[0];
      if (!newVideoTrack) return;

      newVideoTrack.enabled = cameraEnabledRef.current;

      if (localStreamRef.current) {
        const oldVideoTracks = localStreamRef.current.getVideoTracks();
        oldVideoTracks.forEach((t) => {
          localStreamRef.current.removeTrack(t);
          t.stop();
        });
        localStreamRef.current.addTrack(newVideoTrack);
      } else {
        localStreamRef.current = newStream;
      }
      persistentLocalStream = localStreamRef.current;

      if (localVideoRef.current) {
        localVideoRef.current.srcObject = localStreamRef.current;
        localVideoRef.current.play().catch(() => {});
      }

      await syncVideoTrackToPeers(newVideoTrack, localStreamRef.current);
      setCameraFacingMode(nextFacing);
      showToast(nextFacing === "environment" ? "📷 Switched to Rear Camera" : "🤳 Switched to Front Camera");
    } catch (err) {
      console.warn("Switch camera error:", err);
      showToast("⚠️ Unable to switch camera on this device.");
    }
  };

  // Activate a presentation stream (native screen capture OR mobile slide canvas)
  const activatePresentationStream = async (displayStream, label = "Screen") => {
    if (mobileCanvasCleanupRef.current) {
      mobileCanvasCleanupRef.current();
      mobileCanvasCleanupRef.current = null;
    }

    screenStreamRef.current = displayStream;
    isSharingScreenRef.current = true;
    setIsSharingScreen(true);
    setShowMobilePresentModal(false);

    if (localVideoRef.current) {
      localVideoRef.current.srcObject = displayStream;
      localVideoRef.current.play().catch(() => {});
    }

    const screenTrack = displayStream.getVideoTracks()[0];
    await syncVideoTrackToPeers(screenTrack, displayStream);

    if (socketRef.current) {
      socketRef.current.emit("screen-share-status", { isSharing: true });
      setActivePresenter({
        socketId: socketRef.current.id,
        userName,
        role
      });
    }

    showToast(`🖥️ ${label} presentation is live!`);

    if (screenTrack) {
      screenTrack.onended = () => {
        stopScreenShareRef.current?.();
      };
    }
  };

  // Mobile APK / WebView Fallback: Share an Image / Slide via Canvas Video Stream
  const startImageSlideShare = (file) => {
    if (!file) return;
    const reader = new FileReader();
    reader.onload = () => {
      const img = new Image();
      img.onload = async () => {
        const canvas = document.createElement("canvas");
        canvas.width = 1280;
        canvas.height = 720;
        const ctx = canvas.getContext("2d");

        const drawSlide = () => {
          ctx.fillStyle = "#0b1120";
          ctx.fillRect(0, 0, canvas.width, canvas.height);
          const scale = Math.min(canvas.width / img.width, canvas.height / img.height);
          const w = img.width * scale;
          const h = img.height * scale;
          const x = (canvas.width - w) / 2;
          const y = (canvas.height - h) / 2;
          ctx.drawImage(img, x, y, w, h);
        };

        drawSlide();
        const stream = canvas.captureStream ? canvas.captureStream(10) : null;
        if (!stream) {
          showToast("⚠️ Presentation stream not supported on this device.");
          return;
        }
        const refreshInterval = setInterval(drawSlide, 500);
        mobileCanvasCleanupRef.current = () => clearInterval(refreshInterval);
        await activatePresentationStream(stream, `Slide (${file.name})`);
      };
      img.src = reader.result;
    };
    reader.readAsDataURL(file);
  };

  // Screen Share Handling (Requires Trust >= 70)
  const startScreenShare = async () => {
    if (!isTeacher && trustScore < 70 && !capabilities.screen_share?.allowed) {
      showToast("🔒 Screen Sharing requires Continuous Trust Score >= 70. Please Step-Up.");
      setStepUpReason("screen_share");
      setStepUpOpen(true);
      return;
    }

    const hasDisplayMedia =
      typeof navigator !== "undefined" &&
      navigator.mediaDevices &&
      typeof navigator.mediaDevices.getDisplayMedia === "function";

    if (!hasDisplayMedia) {
      // Android WebView / mobile browsers without getDisplayMedia: open mobile presentation picker
      setShowMobilePresentModal(true);
      return;
    }

    try {
      const displayStream = await navigator.mediaDevices.getDisplayMedia({
        video: { cursor: "always" },
        audio: false
      });
      await activatePresentationStream(displayStream, "Screen");
    } catch (err) {
      console.warn("Screen share error:", err);
      if (err?.name === "NotSupportedError" || err?.name === "TypeError") {
        setShowMobilePresentModal(true);
      } else if (err?.name !== "NotAllowedError" && err?.name !== "AbortError") {
        showToast("⚠️ Screen share unavailable on this browser.");
      }
    }
  };

  const stopScreenShare = async (silent = false) => {
    if (mobileCanvasCleanupRef.current) {
      mobileCanvasCleanupRef.current();
      mobileCanvasCleanupRef.current = null;
    }
    if (screenStreamRef.current) {
      screenStreamRef.current.getTracks().forEach((t) => t.stop());
      screenStreamRef.current = null;
    }
    isSharingScreenRef.current = false;
    setIsSharingScreen(false);

    // Restore camera video track
    if (localStreamRef.current) {
      if (localVideoRef.current) {
        localVideoRef.current.srcObject = localStreamRef.current;
        localVideoRef.current.play().catch(() => {});
      }
      const cameraTrack = localStreamRef.current.getVideoTracks()[0] || null;
      await syncVideoTrackToPeers(cameraTrack, localStreamRef.current);
    }

    if (socketRef.current) {
      socketRef.current.emit("screen-share-status", { isSharing: false });
      setActivePresenter((prev) => (prev?.socketId === socketRef.current?.id ? null : prev));
    }
    if (!silent) {
      showToast("Screen sharing stopped");
    }
  };

  stopScreenShareRef.current = stopScreenShare;

  // Step-Up Verification Success Handler (+20 Boost)
  const handleStepUpSuccess = (method) => {
    setStepUpOpen(false);
    if (socketRef.current && socketRef.current.connected) {
      socketRef.current.emit("step-up-verify", { method });
    } else {
      // Direct REST fallback
      axios.post(`${getApiBaseUrl()}/api/trust/step-up`, {
        classroomId: cleanClassroomId,
        participantKey: socketRef.current?.id || "local",
        method
      }).then(res => {
        if (res.data?.success) {
          setTrustScore(res.data.trustScore);
          setCapabilities(res.data.capabilities || {});
        }
      }).catch(() => {});
    }
    showToast("🎉 Step-Up verified! Continuous Trust score boosted +20 points.");
  };

  // Layer 1 Continuous Zero-Trust Event Collector
  useEffect(() => {
    if (isTeacher || admissionStatus !== "admitted") return;

    const handleVisibilityChange = () => {
      if (document.hidden) {
        if (socketRef.current && socketRef.current.connected) {
          socketRef.current.emit("trust-activity-event", {
            eventType: "TAB_SWITCH",
            metadata: { timestamp: Date.now() }
          });
        }
      } else {
        if (socketRef.current && socketRef.current.connected) {
          socketRef.current.emit("trust-activity-event", {
            eventType: "WINDOW_FOCUS",
            metadata: { timestamp: Date.now() }
          });
        }
      }
    };

    const handleWindowBlur = () => {
      if (socketRef.current && socketRef.current.connected) {
        socketRef.current.emit("trust-activity-event", {
          eventType: "WINDOW_BLUR",
          metadata: { timestamp: Date.now() }
        });
      }
    };

    document.addEventListener("visibilitychange", handleVisibilityChange);
    window.addEventListener("blur", handleWindowBlur);

    return () => {
      document.removeEventListener("visibilitychange", handleVisibilityChange);
      window.removeEventListener("blur", handleWindowBlur);
    };
  }, [isTeacher, admissionStatus]);

  // Prevent accidental browser reload / tab close during active classroom session
  useEffect(() => {
    const handleBeforeUnload = (e) => {
      e.preventDefault();
      e.returnValue = "Are you sure you want to exit the classroom session?";
      return "Are you sure you want to exit the classroom session?";
    };
    window.addEventListener("beforeunload", handleBeforeUnload);
    return () => window.removeEventListener("beforeunload", handleBeforeUnload);
  }, []);

  const leaveClassroom = () => {
    setShowLeaveConfirmModal(false);
    if (mobileCanvasCleanupRef.current) {
      mobileCanvasCleanupRef.current();
      mobileCanvasCleanupRef.current = null;
    }
    stopPersistentStream();
    if (screenStreamRef.current) {
      screenStreamRef.current.getTracks().forEach((t) => t.stop());
      screenStreamRef.current = null;
    }
    isSharingScreenRef.current = false;
    localStreamRef.current = null;
    if (socketRef.current) {
      socketRef.current.emit("leave-classroom");
    }
    navigate(isTeacher ? "/teacher-dashboard" : "/student-dashboard");
  };

  const endClassroomForAll = () => {
    setShowLeaveConfirmModal(false);
    if (mobileCanvasCleanupRef.current) {
      mobileCanvasCleanupRef.current();
      mobileCanvasCleanupRef.current = null;
    }
    stopPersistentStream();
    if (screenStreamRef.current) {
      screenStreamRef.current.getTracks().forEach((t) => t.stop());
      screenStreamRef.current = null;
    }
    isSharingScreenRef.current = false;
    localStreamRef.current = null;
    if (socketRef.current && isTeacher) {
      socketRef.current.emit("teacher-end-class-for-all", { classroomId: cleanClassroomId });
      socketRef.current.emit("leave-classroom");
    }
    showToast("Classroom session ended for all students.");
    navigate("/teacher-dashboard");
  };

  const updateClassroomSettings = (partialSettings) => {
    if (!isTeacher || !socketRef.current) return;
    const updated = { ...classroomSettings, ...partialSettings };
    setClassroomSettings(updated);
    socketRef.current.emit("teacher-update-classroom-settings", {
      classroomId: cleanClassroomId,
      settings: partialSettings
    });
    showToast("✓ Classroom permissions updated");
  };

  // ===================================
  // TEACHER HOST ACTIONS
  // ===================================

  const handleAdmitStudent = (studentSocketId) => {
    if (isTeacher) {
      const admittedStudent = waitingStudents.find((s) => s.socketId === studentSocketId) || latestKnocker;
      const sEmail = admittedStudent?.userEmail || "";
      const sId = admittedStudent?.userId || "";
      const sName = admittedStudent?.userName || "Student";

      // Mark in admittedStudentsRef immediately so knocking toasts / intervals are suppressed
      if (studentSocketId) admittedStudentsRef.current.add(studentSocketId);
      if (sEmail) admittedStudentsRef.current.add(sEmail.toLowerCase());
      if (sId) admittedStudentsRef.current.add(sId);

      // Clear knocking banner and waiting list immediately
      setLatestKnocker((prev) => (prev?.socketId === studentSocketId || (sEmail && prev?.userEmail === sEmail) ? null : prev));
      setWaitingStudents((prev) => prev.filter((s) => s.socketId !== studentSocketId && (!sEmail || s.userEmail !== sEmail)));

      // 1. Socket emit
      if (socketRef.current && socketRef.current.connected) {
        socketRef.current.emit("admit-student", {
          socketId: studentSocketId,
          studentEmail: sEmail,
          studentId: sId,
          studentName: sName,
          classroomId: cleanClassroomId
        });
      }

      // 2. HTTP admit fallback
      const backend = getApiBaseUrl();
      if (backend) {
        axios.post(`${backend}/api/classrooms/${cleanClassroomId}/admit`, {
          socketId: studentSocketId,
          studentEmail: sEmail,
          studentId: sId,
          studentName: sName
        }).catch((e) => console.warn("HTTP admit fallback:", e.message));
      }

      // 3. LocalStorage persistence for same-browser/device testing
      try {
        const studentKey = sEmail ? sEmail.toLowerCase() : sName;
        localStorage.setItem(`vc_admitted_${cleanClassroomId}_${studentKey}`, JSON.stringify({ status: "admitted", timestamp: Date.now() }));
        if (sEmail) {
          localStorage.setItem(`vc_admitted_${cleanClassroomId}_${sEmail.toLowerCase()}`, JSON.stringify({ status: "admitted", timestamp: Date.now() }));
        }
        const currentWaiting = JSON.parse(localStorage.getItem(`vc_waiting_${cleanClassroomId}`) || "[]");
        const remaining = currentWaiting.filter((s) => s.socketId !== studentSocketId && (!sEmail || s.userEmail !== sEmail));
        localStorage.setItem(`vc_waiting_${cleanClassroomId}`, JSON.stringify(remaining));
      } catch (e) {}

      // 4. Cross-tab BroadcastChannel
      if (broadcastChannelRef.current) {
        broadcastChannelRef.current.postMessage({
          type: "admission-accepted",
          studentId: studentSocketId,
          studentEmail: sEmail,
          studentName: sName
        });
      }

      // 5. Optimistically add to remoteUserData so student appears immediately
      if (admittedStudent && studentSocketId) {
        setRemoteUserData((prev) => ({
          ...prev,
          [studentSocketId]: {
            role: "student",
            userName: sName,
            userEmail: sEmail
          }
        }));
      }

      showToast(`🎉 Admitted ${sName} into the classroom!`);
    }
  };

  const handleRejectStudent = (studentSocketId) => {
    if (isTeacher) {
      const rejectedStudent = waitingStudents.find((s) => s.socketId === studentSocketId) || latestKnocker;
      const sEmail = rejectedStudent?.userEmail || "";
      const sId = rejectedStudent?.userId || "";
      const sName = rejectedStudent?.userName || "Student";

      if (studentSocketId) admittedStudentsRef.current.add(studentSocketId);
      if (sEmail) admittedStudentsRef.current.add(sEmail.toLowerCase());
      if (sId) admittedStudentsRef.current.add(sId);

      setLatestKnocker((prev) => (prev?.socketId === studentSocketId || (sEmail && prev?.userEmail === sEmail) ? null : prev));
      setWaitingStudents((prev) => prev.filter((s) => s.socketId !== studentSocketId && (!sEmail || s.userEmail !== sEmail)));

      if (socketRef.current && socketRef.current.connected) {
        socketRef.current.emit("reject-student", {
          socketId: studentSocketId,
          studentEmail: sEmail,
          studentId: sId,
          studentName: sName,
          classroomId: cleanClassroomId,
          reason: "The teacher has declined your request to join."
        });
      }

      const backend = getApiBaseUrl();
      if (backend) {
        axios.post(`${backend}/api/classrooms/${cleanClassroomId}/reject`, {
          socketId: studentSocketId,
          studentEmail: sEmail,
          studentId: sId,
          reason: "The teacher has declined your request to join."
        }).catch((e) => console.warn("HTTP reject fallback:", e.message));
      }

      try {
        const studentKey = sEmail ? sEmail.toLowerCase() : sName;
        localStorage.setItem(`vc_rejected_${cleanClassroomId}_${studentKey}`, JSON.stringify({ status: "rejected", timestamp: Date.now() }));
        const currentWaiting = JSON.parse(localStorage.getItem(`vc_waiting_${cleanClassroomId}`) || "[]");
        const remaining = currentWaiting.filter((s) => s.socketId !== studentSocketId && (!sEmail || s.userEmail !== sEmail));
        localStorage.setItem(`vc_waiting_${cleanClassroomId}`, JSON.stringify(remaining));
      } catch (e) {}

      if (broadcastChannelRef.current) {
        broadcastChannelRef.current.postMessage({
          type: "admission-rejected",
          studentId: studentSocketId,
          studentEmail: sEmail,
          reason: "The teacher has declined your request to join."
        });
      }

      showToast("Admission request declined.");
    }
  };

  const handleAdmitAll = () => {
    if (!isTeacher || waitingStudents.length === 0) return;
    const count = waitingStudents.length;

    waitingStudents.forEach((student) => {
      if (student.socketId) admittedStudentsRef.current.add(student.socketId);
      if (student.userEmail) admittedStudentsRef.current.add(student.userEmail.toLowerCase());
      if (student.userId) admittedStudentsRef.current.add(student.userId);
      try {
        const studentKey = student.userEmail ? student.userEmail.toLowerCase() : student.userName;
        localStorage.setItem(`vc_admitted_${cleanClassroomId}_${studentKey}`, JSON.stringify({ status: "admitted", timestamp: Date.now() }));
      } catch (e) {}
    });

    try {
      localStorage.setItem(`vc_waiting_${cleanClassroomId}`, "[]");
    } catch (e) {}

    if (socketRef.current && socketRef.current.connected) {
      socketRef.current.emit("admit-all-students", { classroomId: cleanClassroomId });
    } else {
      waitingStudents.forEach((student) => handleAdmitStudent(student.socketId));
    }

    if (broadcastChannelRef.current) {
      broadcastChannelRef.current.postMessage({ type: "admission-accepted-all" });
    }
    setWaitingStudents([]);
    setLatestKnocker(null);
    showToast(`Admitted all ${count} waiting students!`);
  };

  const handleKickStudent = (studentSocketId, name) => {
    if (window.confirm(`Are you sure you want to remove ${name || "this student"} from the classroom?`)) {
      if (socketRef.current && isTeacher) {
        socketRef.current.emit("kick-student", {
          socketId: studentSocketId,
          classroomId: cleanClassroomId,
          reason: "You were removed from the class by the teacher."
        });
        setRemoteUserData((prev) => {
          const updated = { ...prev };
          delete updated[studentSocketId];
          return updated;
        });
        setRemoteStreams((prev) => {
          const updated = { ...prev };
          delete updated[studentSocketId];
          return updated;
        });
        setPinnedSocketId((prev) => (prev === studentSocketId ? null : prev));
        showToast("Student removed from class.");
      }
    }
  };

  const handleRemoteMuteStudent = (studentSocketId, currentlyMuted = false) => {
    if (socketRef.current && isTeacher) {
      const nextMute = !currentlyMuted;
      socketRef.current.emit("teacher-remote-mute", {
        targetSocketId: studentSocketId,
        mute: nextMute
      });
      setRemoteUserData((prev) => {
        const existing = prev[studentSocketId];
        if (!existing) return prev;
        return { ...prev, [studentSocketId]: { ...existing, micEnabled: !nextMute } };
      });
      showToast(nextMute ? "Muted student's microphone." : "Requested student to unmute.");
    }
  };

  const handleRemoteVideoToggle = (studentSocketId, currentlyOff = false) => {
    if (socketRef.current && isTeacher) {
      const nextVideoOff = !currentlyOff;
      socketRef.current.emit("teacher-remote-video", {
        targetSocketId: studentSocketId,
        videoOff: nextVideoOff
      });
      setRemoteUserData((prev) => {
        const existing = prev[studentSocketId];
        if (!existing) return prev;
        return { ...prev, [studentSocketId]: { ...existing, cameraEnabled: !nextVideoOff } };
      });
      showToast(nextVideoOff ? "Turned off student's camera." : "Enabled student's camera.");
    }
  };

  const handleMuteAll = () => {
    if (socketRef.current && isTeacher) {
      socketRef.current.emit("teacher-mute-all", { classroomId: cleanClassroomId });
      setRemoteUserData((prev) => {
        const next = { ...prev };
        Object.keys(next).forEach((k) => {
          if (next[k]?.role !== "teacher") {
            next[k] = { ...next[k], micEnabled: false };
          }
        });
        return next;
      });
      showToast("Muted all students in the classroom.");
    }
  };

  const handleStopStudentScreenShare = (studentSocketId) => {
    if (socketRef.current && isTeacher) {
      socketRef.current.emit("teacher-stop-screen-share", { targetSocketId: studentSocketId });
      setActivePresenter(null);
      showToast("Stopped student's screen presentation.");
    }
  };

  const handleLowerHand = (studentSocketId) => {
    if (socketRef.current && isTeacher) {
      socketRef.current.emit("teacher-lower-hand", { targetSocketId: studentSocketId });
      setRemoteUserData((prev) => {
        const existing = prev[studentSocketId];
        if (!existing) return prev;
        return { ...prev, [studentSocketId]: { ...existing, handRaised: false } };
      });
    }
  };

  const handleLowerAllHands = () => {
    if (socketRef.current && isTeacher) {
      socketRef.current.emit("teacher-lower-all-hands");
      setRemoteUserData((prev) => {
        const next = { ...prev };
        Object.keys(next).forEach((k) => {
          if (next[k]) next[k] = { ...next[k], handRaised: false };
        });
        return next;
      });
      showToast("Lowered all raised hands.");
    }
  };

  // ===================================
  // RENDER: WAITING ROOM (STUDENTS ONLY)
  // ===================================
  if (admissionStatus === "waiting") {
    return (
      <div className="classroom-page" style={{ display: "flex", justifyContent: "center", alignItems: "center" }}>
        <div className="waiting-room-card">
          <div className="waiting-spinner-pulse" />
          <div className="waiting-badge">Security Admission Gate</div>

          <h2>Waiting for Teacher to Admit You</h2>
          <p className="waiting-desc">
            Your identity has been verified via OTP. The classroom host (Teacher) has received your request and will admit you into the live session shortly.
          </p>

          {/* Google Meet Style Pre-Join Camera & Mic Check */}
          <div className="waiting-av-preview">
            <div className="waiting-av-video-box">
              {cameraEnabled ? (
                <video
                  ref={handleLocalVideoRef}
                  autoPlay
                  muted
                  playsInline
                />
              ) : (
                <div className="waiting-av-off-slate">
                  <IconVideoOff size={26} />
                  <span>Camera is off</span>
                </div>
              )}
            </div>
            <div className="waiting-av-toggles">
              <button
                type="button"
                onClick={toggleMicrophone}
                className={`waiting-av-btn ${micEnabled ? "on" : "off"}`}
              >
                {micEnabled ? <IconMic size={15} /> : <IconMicOff size={15} />}
                <span>{micEnabled ? "Mic On" : "Mic Off"}</span>
              </button>
              <button
                type="button"
                onClick={toggleCamera}
                className={`waiting-av-btn ${cameraEnabled ? "on" : "off"}`}
              >
                {cameraEnabled ? <IconVideo size={15} /> : <IconVideoOff size={15} />}
                <span>{cameraEnabled ? "Camera On" : "Camera Off"}</span>
              </button>
            </div>
          </div>

          <div className="waiting-meta-strip">
            <div className="waiting-meta-item">
              <span>Room Code</span>
              <strong>{classroomId}</strong>
            </div>
            <div className="waiting-meta-item">
              <span>Participant</span>
              <strong>{userName}</strong>
            </div>
            <div className="waiting-meta-item">
              <span>Status</span>
              <strong style={{ color: "var(--accent-amber)" }}>Pending Approval</strong>
            </div>
          </div>

          <div style={{ display: "flex", gap: "12px", justifyContent: "center", marginTop: "24px", flexWrap: "wrap" }}>
            <button
              type="button"
              onClick={() => setIsBackendModalOpen(true)}
              style={{
                background: "rgba(99, 102, 241, 0.15)",
                border: "1px solid rgba(99, 102, 241, 0.4)",
                color: "#c7d2fe",
                borderRadius: "8px",
                padding: "10px 18px",
                fontSize: "13px",
                cursor: "pointer"
              }}
            >
              🌐 Server Settings
            </button>
            <button onClick={() => setShowLeaveConfirmModal(true)} className="leave-button" style={{ padding: "10px 24px", fontSize: "14px" }}>
              Leave Waiting Room
            </button>
          </div>
        </div>

        {showLeaveConfirmModal && (
          <div className="leave-modal-overlay" onClick={() => setShowLeaveConfirmModal(false)}>
            <div className="leave-modal-card" onClick={(e) => e.stopPropagation()}>
              <div className="leave-modal-icon-wrap">
                <span className="leave-modal-icon">🚪</span>
              </div>
              <h3 className="leave-modal-title">Leave Waiting Room?</h3>
              <p className="leave-modal-desc">
                Are you sure you want to cancel your entry request and return to the dashboard?
              </p>
              <div className="leave-modal-actions">
                <button
                  type="button"
                  onClick={leaveClassroom}
                  className="leave-modal-btn danger"
                >
                  🚪 Confirm & Leave
                </button>
                <button
                  type="button"
                  onClick={() => setShowLeaveConfirmModal(false)}
                  className="leave-modal-btn primary"
                >
                  ✕ Stay in Waiting Room
                </button>
              </div>
            </div>
          </div>
        )}

        <BackendConfigModal
          isOpen={isBackendModalOpen}
          onClose={() => setIsBackendModalOpen(false)}
          onServerUpdated={() => {
            checkHealth();
            connectSocket(true);
          }}
        />
      </div>
    );
  }

  // ===================================
  // RENDER: REJECTED SCREEN
  // ===================================
  if (admissionStatus === "rejected") {
    return (
      <div className="classroom-page" style={{ display: "flex", justifyContent: "center", alignItems: "center" }}>
        <div className="waiting-room-card" style={{ borderColor: "rgba(244, 63, 94, 0.4)" }}>
          <div style={{ fontSize: "48px", marginBottom: "12px" }}>🚫</div>
          <h2 style={{ color: "#fb7185" }}>Admission Request Declined</h2>
          <p className="waiting-desc">{rejectionReason}</p>
          <p style={{ fontSize: "13px", color: "var(--text-muted)" }}>Redirecting to dashboard...</p>
        </div>
      </div>
    );
  }

  // ===================================
  // RENDER: LIVE CLASSROOM & HOST CONTROLS
  // ===================================
  // Separate streams for Teacher vs Student view
  const teacherUserEntry = Object.entries(remoteUserData).find(
    ([, meta]) => meta?.role === "teacher"
  );
  const teacherSocketId = teacherUserEntry ? teacherUserEntry[0] : null;
  const teacherStream = teacherSocketId ? remoteStreams[teacherSocketId] : null;
  const teacherDisplayName = teacherUserEntry && teacherUserEntry[1]?.userName
    ? teacherUserEntry[1].userName
    : "Teacher";

  // Admitted students list (derived from presence in remoteUserData)
  const admittedStudents = Object.entries(remoteUserData).filter(
    ([sockId, meta]) => meta?.role !== "teacher"
  );

  return (
    <div className="classroom-page">
      {/* Toast Notification */}
      {toastMessage && (
        <div className="classroom-toast">
          <span>{toastMessage}</span>
        </div>
      )}

      {/* TEACHER KNOCKING NOTIFICATION BANNER */}
      {isTeacher && latestKnocker && (
        <div className="knocking-banner">
          <div className="knocking-info">
            <span className="knocking-pulse" />
            <div>
              <strong>{latestKnocker.userName}</strong>
              <span className="knocking-email">({latestKnocker.userEmail || "Student"}) wants to enter the class</span>
            </div>
          </div>
          <div className="knocking-actions">
            <button onClick={() => handleAdmitStudent(latestKnocker.socketId)} className="admit-btn">
              <IconCheck size={14} />
              <span>Admit</span>
            </button>
            <button onClick={() => handleRejectStudent(latestKnocker.socketId)} className="deny-btn">
              <IconX size={14} />
              <span>Deny</span>
            </button>
          </div>
        </div>
      )}

      {/* TOP HEADER (MINIMAL GOOGLE MEET STYLE) */}
      <div className="classroom-header">
        <div className="classroom-header-left">
          <Link to={isTeacher ? "/teacher-dashboard" : "/student-dashboard"} className="vc-logo" style={{ textDecoration: "none" }}>
            <div className="vc-logo-icon" style={{ width: "22px", height: "22px" }}>
              <svg width="13" height="13" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.5">
                <path d="M22 10v6M2 10l10-5 10 5-10 5z" />
              </svg>
            </div>
            <div className="vc-logo-text" style={{ fontSize: "14px" }}>
              Virtual<span>Class</span>
            </div>
          </Link>

          <div className="classroom-room-pill">
            <span className="room-code-text">{classroomId}</span>
            <button
              type="button"
              onClick={() => {
                navigator.clipboard.writeText(classroomId);
                showToast(`📋 Room Code "${classroomId}" copied!`);
              }}
              title="Copy Room Code"
              className="room-copy-btn"
            >
              <IconCopy size={12} />
            </button>
            <span className="header-role-badge">
              {isTeacher ? "Host" : "Student"}
            </span>
          </div>

          {/* Quick Leave and Mobile Toggle */}
          <div className="mobile-header-quick-actions">
            <button
              type="button"
              onClick={() => setShowMobileHeaderDetails(!showMobileHeaderDetails)}
              className="mobile-header-pill-btn"
              title="Toggle Info"
            >
              <span>{showMobileHeaderDetails ? "Hide ▲" : "Info ▼"}</span>
            </button>
            <button
              type="button"
              onClick={() => setShowLeaveConfirmModal(true)}
              className="mobile-header-leave-btn"
              title="Leave Session"
            >
              <IconPhoneOff size={12} />
              <span>Leave</span>
            </button>
          </div>
        </div>

        <div className={`classroom-header-badges ${showMobileHeaderDetails ? "mobile-expanded" : ""}`}>
          {/* Continuous Trust Badge */}
          <TrustStatusBadge
            trustScore={trustScore}
            capabilities={capabilities}
            latestReason={latestReason}
            threatLevel={threatLevel}
            anomalyScore={anomalyScore}
            onOpenStepUp={() => {
              setStepUpReason("general");
              setStepUpOpen(true);
            }}
            onOpenAuditLogs={() => setAuditModalOpen(true)}
            isTeacher={isTeacher}
          />

          {/* Compact Server Status */}
          <button
            type="button"
            onClick={() => setIsBackendModalOpen(true)}
            title="Live Backend Server Settings"
            className="header-server-pill"
            style={{
              background: serverOnline ? "rgba(16, 185, 129, 0.14)" : "rgba(245, 158, 11, 0.14)",
              border: `1px solid ${serverOnline ? "rgba(16, 185, 129, 0.35)" : "rgba(245, 158, 11, 0.35)"}`,
              color: serverOnline ? "#6ee7b7" : "#fcd34d"
            }}
          >
            <IconServer size={12} />
            <span>{serverOnline ? "Live" : "Server"}</span>
          </button>

          {/* Compact SFU / Latency Diagnostics */}
          <button
            type="button"
            onClick={() => setDiagnosticsOpen(true)}
            title="Network Diagnostics & Adaptive SFU"
            className="header-server-pill"
            style={{
              background: "rgba(99, 102, 241, 0.14)",
              border: "1px solid rgba(99, 102, 241, 0.35)",
              color: "#a5b4fc"
            }}
          >
            <IconZap size={12} />
            <span>RTT</span>
          </button>

          {/* Waiting Room Counter for Teacher */}
          {isTeacher && (
            <button
              onClick={() => {
                setShowHostPanel(!showHostPanel);
                setHostPanelTab("waiting");
              }}
              className="host-badge-btn"
              title="Waiting Room"
            >
              <IconClock size={12} />
              <span>Lobby</span>
              {waitingStudents.length > 0 && (
                <span className="waiting-counter-badge">{waitingStudents.length}</span>
              )}
            </button>
          )}

          {/* Host Panel Toggle */}
          {isTeacher && (
            <button
              onClick={() => {
                setShowHostPanel(!showHostPanel);
                setHostPanelTab("active");
              }}
              className="host-manage-btn"
              title="Manage Participants"
            >
              <IconUsers size={12} />
              <span>People ({admittedStudents.length})</span>
            </button>
          )}
        </div>
      </div>

      {/* ========================================================
          STUDENT VIEW: PRIVATE 1-ON-1 WITH TEACHER (ISOLATED)
          Other students are completely hidden from this view
          ======================================================== */}
      {!isTeacher && (
        <div className="student-private-container">
          <div className="student-privacy-bar">
            <span className="privacy-pill-tag">
              <IconLock size={13} />
              <span>Private Student View</span>
            </span>
            <span>
              You are in an isolated session with the Teacher. Other students cannot see you, and you cannot see them.
            </span>
          </div>

          {/* Active Exam Banner Prompt for Student */}
          {activeExam?.isOpen && !myExamSubmission && (
            <div className="student-exam-action-banner" onClick={() => setExamModalOpen(true)}>
              <div className="exam-banner-info">
                <span className="exam-live-indicator-dot" />
                <div>
                  <strong style={{ display: "inline-flex", alignItems: "center", gap: "6px" }}>
                    <IconFileText size={16} /> Proctored Examination Active: "{activeExam.title}"
                  </strong>
                  <span>{activeExam.questions?.length || 0} Questions • {activeExam.durationMinutes || 15} Mins • Tap to Open & Submit</span>
                </div>
              </div>
              <button type="button" className="exam-banner-launch-btn">
                <span>Begin Exam</span>
                <IconArrowRight size={14} />
              </button>
            </div>
          )}

          {/* Main Stage: Highlights the Teacher's Feed (or Self Presentation Preview) */}
          <div className={`student-teacher-stage ${isFullscreenVideo ? "fullscreen-stage" : ""} ${(isSharingScreen || activePresenter?.socketId === teacherSocketId) ? "presenting-stage" : ""}`}>
            <div className="teacher-stage-badge">
              <IconUser size={14} />
              <span>
                {isSharingScreen
                  ? "🖥️ You are presenting your screen"
                  : activePresenter?.socketId === teacherSocketId
                  ? `🖥️ ${teacherDisplayName} is presenting`
                  : `${teacherDisplayName} (Instructor)`}
              </span>
              {!isSharingScreen && teacherUserEntry?.[1]?.micEnabled === false && (
                <span className="stage-muted-pill" title="Instructor Muted">
                  <IconMicOff size={12} /> Muted
                </span>
              )}
            </div>

            {isSharingScreen && (
              <button
                type="button"
                onClick={() => stopScreenShare()}
                className="stop-presenting-banner-btn"
              >
                <IconX size={13} />
                <span>Stop Presenting</span>
              </button>
            )}

            <button
              type="button"
              onClick={() => setIsFullscreenVideo(!isFullscreenVideo)}
              className="stage-fullscreen-btn"
              title={isFullscreenVideo ? "Exit Fullscreen" : "Fullscreen Video"}
            >
              <span>{isFullscreenVideo ? "⛶ Exit" : "⛶ Fullscreen"}</span>
            </button>

            {isSharingScreen ? (
              <video
                ref={handleLocalVideoRef}
                autoPlay
                muted
                playsInline
                className="unmirrored-video"
              />
            ) : teacherStream ? (
              <video
                autoPlay
                playsInline
                className={activePresenter?.socketId === teacherSocketId ? "unmirrored-video" : ""}
                ref={(v) => {
                  if (v && v.srcObject !== teacherStream) {
                    v.srcObject = teacherStream;
                  }
                }}
              />
            ) : (
              <div className="teacher-placeholder-slate">
                <div className="teacher-avatar-circle">
                  <IconUser size={38} />
                </div>
                <h3 style={{ fontSize: "20px", color: "var(--text-primary)" }}>
                  {teacherDisplayName}'s Live Classroom
                </h3>
                <p style={{ maxWidth: "400px", fontSize: "14px", lineHeight: "1.5" }}>
                  Connected to classroom session. The teacher's live presentation stream will appear here.
                </p>
              </div>
            )}

            {/* Floating Picture-in-Picture (Student Self Cam, or Teacher Cam when Student is Presenting) */}
            <div className="student-self-pip">
              {isSharingScreen ? (
                teacherStream ? (
                  <video
                    autoPlay
                    playsInline
                    ref={(v) => {
                      if (v && v.srcObject !== teacherStream) {
                        v.srcObject = teacherStream;
                      }
                    }}
                  />
                ) : (
                  <div className="pip-off-placeholder">
                    <IconUser size={22} />
                  </div>
                )
              ) : (
                <video
                  ref={handleLocalVideoRef}
                  autoPlay
                  muted
                  playsInline
                  className={cameraFacingMode === "environment" ? "unmirrored-video" : ""}
                />
              )}
              <div className="student-pip-label">
                <span style={{ display: "inline-flex", alignItems: "center", gap: "4px" }}>
                  <IconUser size={12} /> {isSharingScreen ? teacherDisplayName : `You (${userName})`}
                </span>
                <span>
                  {handRaised && !isSharingScreen && <span style={{ marginRight: "4px" }}>✋</span>}
                  {micEnabled ? <IconMic size={13} /> : <IconMicOff size={13} style={{ color: "#f43f5e" }} />}
                </span>
              </div>
            </div>
          </div>
        </div>
      )}

      {/* ========================================================
          TEACHER VIEW: TEACHER HOST STAGE + ALL STUDENTS GRID
          Teacher sees all admitted students and controls
          ======================================================== */}
      {isTeacher && (
        <>
          {/* Teacher Active Exam Status Banner */}
          {activeExam?.isOpen && (
            <div className="teacher-exam-action-banner" onClick={() => setExamModalOpen(true)}>
              <div className="exam-banner-info">
                <span className="exam-live-indicator-dot" />
                <div>
                  <strong style={{ display: "inline-flex", alignItems: "center", gap: "6px" }}>
                    <IconFileText size={16} /> Live Exam In Progress: "{activeExam.title}"
                  </strong>
                  <span>{activeExam.questions?.length || 0} Questions • Submissions Received: {examSubmissions.length} • Tap to view live student marks</span>
                </div>
              </div>
              <button type="button" className="exam-banner-launch-btn">
                <span>View Results ({examSubmissions.length})</span>
                <IconArrowRight size={14} />
              </button>
            </div>
          )}

          {(() => {
            // Google Meet Spotlight Priority for Teacher Stage:
            // 1) Self Screen Share -> 2) Active Student Presenter -> 3) Pinned Student -> 4) Teacher Camera
            const studentPresenterId =
              !isSharingScreen &&
              activePresenter &&
              activePresenter.socketId !== mySocketId &&
              remoteStreams[activePresenter.socketId]
                ? activePresenter.socketId
                : null;
            const spotlightId = studentPresenterId || (pinnedSocketId && remoteStreams[pinnedSocketId] ? pinnedSocketId : null);
            const spotlightStream = spotlightId ? remoteStreams[spotlightId] : null;
            const spotlightMeta = spotlightId ? remoteUserData[spotlightId] : null;
            const isStagePresenting = isSharingScreen || Boolean(studentPresenterId);

            return (
              <div className="classroom-layout">
                {/* Main Stage (Teacher Host Video or Active Presenter / Pinned Student) */}
                <div className={`teacher-main ${isFullscreenVideo ? "fullscreen-stage" : ""} ${isStagePresenting ? "presenting-stage" : ""}`}>
                  <button
                    type="button"
                    onClick={() => setIsFullscreenVideo(!isFullscreenVideo)}
                    className="stage-fullscreen-btn"
                    title={isFullscreenVideo ? "Exit Fullscreen" : "Fullscreen Video"}
                  >
                    <span>{isFullscreenVideo ? "⛶ Exit" : "⛶ Fullscreen"}</span>
                  </button>

                  {isSharingScreen && (
                    <button
                      type="button"
                      onClick={() => stopScreenShare()}
                      className="stop-presenting-banner-btn"
                    >
                      <IconX size={13} />
                      <span>Stop Presenting</span>
                    </button>
                  )}

                  {studentPresenterId && (
                    <button
                      type="button"
                      onClick={() => handleStopStudentScreenShare(studentPresenterId)}
                      className="stop-presenting-banner-btn"
                    >
                      <IconX size={13} />
                      <span>Stop Student Share</span>
                    </button>
                  )}

                  {!studentPresenterId && pinnedSocketId && (
                    <button
                      type="button"
                      onClick={() => setPinnedSocketId(null)}
                      className="stop-presenting-banner-btn"
                      style={{ background: "rgba(99, 102, 241, 0.9)" }}
                    >
                      <IconX size={13} />
                      <span>Unpin Student</span>
                    </button>
                  )}

                  {spotlightStream ? (
                    <video
                      autoPlay
                      playsInline
                      className="unmirrored-video"
                      ref={(v) => {
                        if (v && v.srcObject !== spotlightStream) {
                          v.srcObject = spotlightStream;
                        }
                      }}
                    />
                  ) : (
                    <video
                      ref={handleLocalVideoRef}
                      autoPlay
                      muted
                      playsInline
                      className={(isSharingScreen || cameraFacingMode === "environment") ? "unmirrored-video" : ""}
                    />
                  )}

                  {/* Self PiP in corner whenever Teacher spotlights a student */}
                  {spotlightStream && (
                    <div className="student-self-pip">
                      <video
                        ref={handleLocalVideoRef}
                        autoPlay
                        muted
                        playsInline
                        className={cameraFacingMode === "environment" ? "unmirrored-video" : ""}
                      />
                      <div className="student-pip-label">
                        <span>You (Host)</span>
                      </div>
                    </div>
                  )}

                  <div className="main-video-label">
                    <IconUser size={14} />
                    <span>
                      {isSharingScreen
                        ? `🖥️ ${userName} (You are presenting)`
                        : studentPresenterId
                        ? `🖥️ ${spotlightMeta?.userName || activePresenter?.userName || "Student"} is presenting`
                        : spotlightId
                        ? `📌 ${spotlightMeta?.userName || "Student"} (Pinned)`
                        : `${userName} (You - Host)`}
                    </span>
                  </div>
                </div>


          {/* Admitted Students Grid / Sidebar */}
          <div className="student-sidebar">
            <div className="student-sidebar-header">
              <h3>Participants</h3>
              <span>{admittedStudents.length}</span>
            </div>

            {admittedStudents.length > 4 && (
              <input
                type="text"
                className="student-search-input"
                placeholder="Search student..."
                value={studentSearchQuery}
                onChange={(e) => setStudentSearchQuery(e.target.value)}
              />
            )}

            <div className={`student-list ${admittedStudents.length > 3 ? "compact-grid" : ""}`}>
              {admittedStudents.length === 0 && (
                <div className="no-students">
                  No students admitted yet.
                </div>
              )}

              {admittedStudents
                .filter(([, meta]) =>
                  !studentSearchQuery.trim() ||
                  (meta?.userName || "").toLowerCase().includes(studentSearchQuery.trim().toLowerCase())
                )
                .map(([sockId, meta]) => {
                const stream = remoteStreams[sockId];
                const isStudentPresenting = activePresenter?.socketId === sockId;
                const isStudentMuted = meta?.micEnabled === false;
                const isStudentCamOff = meta?.cameraEnabled === false;
                const isStudentHandRaised = Boolean(meta?.handRaised);
                const isPinned = pinnedSocketId === sockId;
                return (
                  <div className={`student-video ${isStudentHandRaised ? "hand-raised-tile" : ""} ${isStudentPresenting ? "presenting-tile" : ""}`} key={sockId}>
                    {isStudentHandRaised && (
                      <div className="student-hand-badge" title="Hand Raised">
                        ✋ Raised
                      </div>
                    )}
                    {isStudentPresenting && (
                      <div className="student-presenting-badge">
                        🖥️ Presenting
                      </div>
                    )}
                    {stream ? (
                      <video
                        autoPlay
                        playsInline
                        ref={(v) => {
                          if (v && v.srcObject !== stream) {
                            v.srcObject = stream;
                          }
                        }}
                      />
                    ) : (
                      <div className="student-placeholder-slate">
                        <div className="student-avatar-badge">
                          {(meta?.userName || "S").charAt(0).toUpperCase()}
                        </div>
                        <span style={{ fontSize: "13px", fontWeight: "600", color: "#f8fafc", marginTop: "6px" }}>
                          {meta?.userName || "Student"}
                        </span>
                        <span style={{ fontSize: "11px", color: "var(--text-muted)", marginTop: "2px" }}>
                          {isStudentMuted ? "🔇 Muted" : "🎤 Live In Session"}
                        </span>
                      </div>
                    )}
                    <div className="student-label">
                      <span>{meta?.userName || "Student"}</span>
                      {isStudentMuted && <IconMicOff size={12} style={{ color: "#fb7185", marginLeft: "6px" }} />}
                      {isStudentCamOff && <IconVideoOff size={12} style={{ color: "#fbbf24", marginLeft: "4px" }} />}
                      {meta?.role === "teacher" && <span style={{ color: "#c084fc", marginLeft: "4px" }}>(Teacher)</span>}
                    </div>

                    {/* Teacher Quick Controls overlay on participant card */}
                    {isTeacher && (
                      <div className="participant-quick-actions">
                        <button
                          title={isPinned ? "Unpin" : "Pin to Stage"}
                          onClick={() => setPinnedSocketId(isPinned ? null : sockId)}
                          className={`quick-action-icon ${isPinned ? "active-pin" : ""}`}
                        >
                          📌
                        </button>
                        <button
                          title={isStudentMuted ? "Unmute Student" : "Mute Student"}
                          onClick={() => handleRemoteMuteStudent(sockId, isStudentMuted)}
                          className="quick-action-icon"
                        >
                          {isStudentMuted ? <IconMic size={14} /> : <IconMicOff size={14} />}
                        </button>
                        <button
                          title={isStudentCamOff ? "Enable Camera" : "Turn Off Camera"}
                          onClick={() => handleRemoteVideoToggle(sockId, isStudentCamOff)}
                          className="quick-action-icon"
                        >
                          {isStudentCamOff ? <IconVideo size={14} /> : <IconVideoOff size={14} />}
                        </button>
                        {isStudentPresenting && (
                          <button
                            title="Stop Screen Share"
                            onClick={() => handleStopStudentScreenShare(sockId)}
                            className="quick-action-icon danger"
                          >
                            <IconX size={14} />
                          </button>
                        )}
                        <button
                          title="Kick from Class"
                          onClick={() => handleKickStudent(sockId, meta?.userName)}
                          className="quick-action-icon danger"
                        >
                          <IconUserX size={14} />
                        </button>
                      </div>
                    )}
                  </div>
                );
              })}
            </div>
          </div>
        </div>
              );
          })()}

        {/* TEACHER HOST MANAGEMENT DRAWER / MODAL */}
        {isTeacher && showHostPanel && (
          <aside className="host-management-drawer">
            <div className="host-drawer-header">
              <h3>Host Control Panel</h3>
              <button onClick={() => setShowHostPanel(false)} className="drawer-close-btn">&times;</button>
            </div>

            {/* Host Tabs */}
            <div className="host-drawer-tabs">
              <button
                onClick={() => setHostPanelTab("waiting")}
                className={`drawer-tab-btn ${hostPanelTab === "waiting" ? "active" : ""}`}
              >
                Waiting ({waitingStudents.length})
              </button>
              <button
                onClick={() => setHostPanelTab("active")}
                className={`drawer-tab-btn ${hostPanelTab === "active" ? "active" : ""}`}
              >
                Students ({admittedStudents.length})
              </button>
              <button
                onClick={() => setHostPanelTab("settings")}
                className={`drawer-tab-btn ${hostPanelTab === "settings" ? "active" : ""}`}
              >
                Master Controls
              </button>
            </div>

            {/* TAB 1: WAITING ROOM LIST */}
            {hostPanelTab === "waiting" && (
              <div className="drawer-tab-content">
                {waitingStudents.length > 0 && (
                  <button onClick={handleAdmitAll} className="admit-all-btn">
                    <IconCheck size={14} />
                    <span>Admit All Students ({waitingStudents.length})</span>
                  </button>
                )}

                {waitingStudents.length === 0 ? (
                  <div className="drawer-empty-msg">No students waiting for admission.</div>
                ) : (
                  <div className="waiting-students-list">
                    {waitingStudents.map((s) => (
                      <div key={s.socketId} className="waiting-student-row">
                        <div>
                          <strong>{s.userName}</strong>
                          <span className="waiting-student-sub">{s.userEmail || "No email"}</span>
                        </div>
                        <div className="waiting-row-actions">
                          <button onClick={() => handleAdmitStudent(s.socketId)} className="row-admit-btn">
                            <IconCheck size={12} />
                            <span>Admit</span>
                          </button>
                          <button onClick={() => handleRejectStudent(s.socketId)} className="row-deny-btn">
                            <IconX size={12} />
                            <span>Deny</span>
                          </button>
                        </div>
                      </div>
                    ))}
                  </div>
                )}
              </div>
            )}

            {/* TAB 2: ACTIVE PARTICIPANTS MANAGEMENT */}
            {hostPanelTab === "active" && (
              <div className="drawer-tab-content">
                <div style={{ display: "flex", gap: "8px", marginBottom: "10px" }}>
                  <button onClick={handleMuteAll} className="mute-all-btn" style={{ flex: 1, marginBottom: 0 }}>
                    <IconMicOff size={14} />
                    <span>Mute All</span>
                  </button>
                  <button
                    onClick={handleLowerAllHands}
                    className="mute-all-btn"
                    style={{ flex: 1, marginBottom: 0, background: "rgba(245, 158, 11, 0.16)", borderColor: "rgba(245, 158, 11, 0.4)", color: "#fcd34d" }}
                  >
                    <span>✋ Lower Hands</span>
                  </button>
                </div>

                {admittedStudents.length > 4 && (
                  <input
                    type="text"
                    className="student-search-input"
                    placeholder="Filter by name..."
                    value={studentSearchQuery}
                    onChange={(e) => setStudentSearchQuery(e.target.value)}
                  />
                )}

                {admittedStudents.length === 0 ? (
                  <div className="drawer-empty-msg">No other participants currently in room.</div>
                ) : (
                  <div className="active-students-list">
                    {admittedStudents
                      .filter(([, meta]) =>
                        !studentSearchQuery.trim() ||
                        (meta?.userName || "").toLowerCase().includes(studentSearchQuery.trim().toLowerCase())
                      )
                      .map(([sockId]) => {
                      const meta = remoteUserData[sockId] || {};
                      const isMuted = meta.micEnabled === false;
                      const isCamOff = meta.cameraEnabled === false;
                      const isPresenting = activePresenter?.socketId === sockId;
                      return (
                        <div key={sockId} className="active-student-row">
                          <div>
                            <strong>
                              {meta.userName || "Student"} {meta.handRaised ? "✋" : ""} {isPresenting ? "🖥️" : ""}
                            </strong>
                            <span className="waiting-student-sub">
                              {isMuted ? "Muted" : "Mic On"} • {isCamOff ? "Cam Off" : "Cam On"}
                            </span>
                          </div>
                          <div className="host-action-buttons">
                            <button
                              onClick={() => handleRemoteMuteStudent(sockId, isMuted)}
                              className="action-btn-small"
                              title={isMuted ? "Request Unmute" : "Remote Mute"}
                            >
                              {isMuted ? <IconMic size={12} /> : <IconMicOff size={12} />}
                              <span>{isMuted ? "Unmute" : "Mute"}</span>
                            </button>
                            <button
                              onClick={() => handleRemoteVideoToggle(sockId, isCamOff)}
                              className="action-btn-small"
                              title={isCamOff ? "Enable Video" : "Turn Off Video"}
                            >
                              {isCamOff ? <IconVideo size={12} /> : <IconVideoOff size={12} />}
                              <span>{isCamOff ? "Cam On" : "Cam Off"}</span>
                            </button>
                            {meta.handRaised && (
                              <button
                                onClick={() => handleLowerHand(sockId)}
                                className="action-btn-small"
                                title="Lower Hand"
                              >
                                <span>✋ Lower</span>
                              </button>
                            )}
                            {isPresenting && (
                              <button
                                onClick={() => handleStopStudentScreenShare(sockId)}
                                className="action-btn-small danger"
                                title="Stop Screen Share"
                              >
                                <IconX size={12} />
                                <span>Stop Share</span>
                              </button>
                            )}
                            <button
                              onClick={() => handleKickStudent(sockId, meta.userName)}
                              className="action-btn-small danger"
                              title="Remove from Class"
                            >
                              <IconUserX size={12} />
                              <span>Kick</span>
                            </button>
                          </div>
                        </div>
                      );
                    })}
                  </div>
                )}
              </div>
            )}

            {/* TAB 3: MASTER HOST PERMISSIONS & ACCESS SETTINGS */}
            {hostPanelTab === "settings" && (
              <div className="drawer-tab-content host-settings-tab">
                <div className="host-setting-card">
                  <div className="host-setting-info">
                    <span className="host-setting-title">🔒 Lock Classroom</span>
                    <span className="host-setting-desc">Block new students from knocking or entering</span>
                  </div>
                  <label className="switch-toggle">
                    <input
                      type="checkbox"
                      checked={classroomSettings.isLocked}
                      onChange={(e) => updateClassroomSettings({ isLocked: e.target.checked })}
                    />
                    <span className="slider-round" />
                  </label>
                </div>

                <div className="host-setting-card">
                  <div className="host-setting-info">
                    <span className="host-setting-title">💬 Allow Student Chat</span>
                    <span className="host-setting-desc">Students can send messages and share materials</span>
                  </div>
                  <label className="switch-toggle">
                    <input
                      type="checkbox"
                      checked={classroomSettings.allowStudentChat}
                      onChange={(e) => updateClassroomSettings({ allowStudentChat: e.target.checked })}
                    />
                    <span className="slider-round" />
                  </label>
                </div>

                <div className="host-setting-card">
                  <div className="host-setting-info">
                    <span className="host-setting-title">🖥️ Allow Student Screen Share</span>
                    <span className="host-setting-desc">Students can share screens only when permitted</span>
                  </div>
                  <label className="switch-toggle">
                    <input
                      type="checkbox"
                      checked={classroomSettings.allowStudentScreenShare}
                      onChange={(e) => updateClassroomSettings({ allowStudentScreenShare: e.target.checked })}
                    />
                    <span className="slider-round" />
                  </label>
                </div>

                <div className="host-actions-divider" />

                <button onClick={handleMuteAll} className="mute-all-btn" style={{ width: "100%", marginBottom: "10px" }}>
                  <IconMicOff size={16} />
                  <span>Mute All Students' Microphones</span>
                </button>

                <button
                  type="button"
                  onClick={() => setShowLeaveConfirmModal(true)}
                  className="leave-button"
                  style={{ width: "100%", padding: "12px", borderRadius: "10px", fontSize: "14px", fontWeight: "700" }}
                >
                  <IconPhoneOff size={16} />
                  <span>End Class for All Students</span>
                </button>
              </div>
            )}
          </aside>
        )}
      </>
      )}

      {/* BOTTOM CONTROLS BAR */}
      <div className="classroom-controls">
        <button onClick={toggleMicrophone} className={micEnabled ? "ctrl-btn active" : "ctrl-btn inactive"} title={micEnabled ? "Mute Microphone" : "Unmute Microphone"}>
          <span className="btn-icon">{micEnabled ? <IconMic size={18} /> : <IconMicOff size={18} />}</span>
          <span className="btn-label">{micEnabled ? "Mic ON" : "Mic OFF"}</span>
        </button>

        <button onClick={toggleCamera} className={cameraEnabled ? "ctrl-btn active" : "ctrl-btn inactive"} title={cameraEnabled ? "Turn Off Camera" : "Turn On Camera"}>
          <span className="btn-icon">{cameraEnabled ? <IconVideo size={18} /> : <IconVideoOff size={18} />}</span>
          <span className="btn-label">{cameraEnabled ? "Camera ON" : "Camera OFF"}</span>
        </button>

        {hasMultipleCameras && (
          <button onClick={switchCamera} className="ctrl-btn" title="Switch Front / Rear Camera">
            <span className="btn-icon">🔄</span>
            <span className="btn-label">Flip Cam</span>
          </button>
        )}

        {/* Screen Share Button */}
        <button
          onClick={
            !isTeacher && !classroomSettings.allowStudentScreenShare
              ? () => showToast("🔒 Screen sharing is restricted to Teacher only.")
              : isSharingScreen ? () => stopScreenShare() : startScreenShare
          }
          className={`ctrl-btn ${isSharingScreen ? "active screen-active" : ""} ${!isTeacher && !classroomSettings.allowStudentScreenShare ? "restricted" : ""}`}
          title={
            !isTeacher && !classroomSettings.allowStudentScreenShare
              ? "Screen sharing restricted to Teacher only"
              : !isTeacher && trustScore < 70
              ? "Screen Sharing locked (Trust < 70)"
              : "Share Screen"
          }
        >
          <span className="btn-icon"><IconScreenShare size={18} /></span>
          <span className="btn-label">{isSharingScreen ? "Stop Share" : "Share"}</span>
        </button>

        {/* Google Meet Style Raise Hand Button (Students) */}
        {!isTeacher && (
          <button
            onClick={toggleHandRaise}
            className={`ctrl-btn ${handRaised ? "active hand-active" : ""}`}
            title={handRaised ? "Lower Hand" : "Raise Hand"}
          >
            <span className="btn-icon">✋</span>
            <span className="btn-label">{handRaised ? "Lower" : "Hand"}</span>
          </button>
        )}

        {/* Classroom Chat (Layer 5: Trust >= 40) */}
        <button
          onClick={() => setChatOpen(!chatOpen)}
          className={`ctrl-btn ${chatOpen ? "active" : ""}`}
          title="Open Classroom Chat"
        >
          <span className="btn-icon"><IconChat size={18} /></span>
          <span className="btn-label">Chat</span>
          {chatMessages.length > 0 && <span className="ctrl-badge">{chatMessages.length}</span>}
        </button>

        {/* Classroom Resources & Materials */}
        <button
          onClick={() => setFilesOpen(!filesOpen)}
          className={`ctrl-btn ${filesOpen ? "active" : ""}`}
          title="Classroom Learning Resources & Files"
        >
          <span className="btn-icon"><IconFolder size={18} /></span>
          <span className="btn-label">Resources</span>
          {classroomResources.length > 0 && <span className="ctrl-badge">{classroomResources.length}</span>}
        </button>

        {/* Exam & Assessment Studio */}
        <button
          onClick={() => setExamModalOpen(true)}
          className={`ctrl-btn exam-btn ${examModalOpen ? "active" : ""}`}
          title={isTeacher ? "Exam & Quiz Studio (Create/View Submissions)" : "Proctored Examination Mode"}
        >
          <span className="btn-icon"><IconExam size={18} /></span>
          <span className="btn-label">Exam Mode</span>
          {isTeacher ? (
            examSubmissions.length > 0 && <span className="ctrl-badge">{examSubmissions.length}</span>
          ) : (
            activeExam?.isOpen && !myExamSubmission && <span className="ctrl-badge live">Live</span>
          )}
        </button>

        {/* Teacher Trust Dashboard Button */}
        {isTeacher && (
          <button
            onClick={() => setTeacherTrustDrawerOpen(true)}
            className="ctrl-btn host-feature"
            title="Open Continuous Trust Center"
          >
            <span className="btn-icon"><IconShield size={18} /></span>
            <span className="btn-label">Trust Center</span>
            {threatAlerts.length > 0 && <span className="ctrl-badge danger">{threatAlerts.length}</span>}
          </button>
        )}

        {isTeacher && (
          <button
            onClick={() => {
              setShowHostPanel(true);
              setHostPanelTab("waiting");
            }}
            className="ctrl-btn host-feature"
            title="Host Controls & Waiting Room"
          >
            <span className="btn-icon"><IconUsers size={18} /></span>
            <span className="btn-label">Host Controls</span>
            {waitingStudents.length > 0 && <span className="ctrl-badge">{waitingStudents.length}</span>}
          </button>
        )}

        <button className="leave-button" onClick={() => setShowLeaveConfirmModal(true)} title="Leave Session">
          <span className="btn-icon"><IconPhoneOff size={18} /></span>
          <span className="btn-label">Leave</span>
        </button>
      </div>

      {/* Layer 4B Privacy Notice Banner */}
      <PrivacyConsentBanner />

      {/* Layer 2 Step-Up Verification Modal */}
      <StepUpVerificationModal
        isOpen={stepUpOpen}
        requiredCapability={stepUpReason}
        currentScore={trustScore}
        neededScore={70}
        userName={userName}
        onSuccess={handleStepUpSuccess}
        onClose={() => setStepUpOpen(false)}
      />

      {/* Layer 1 Live Classroom Chat Panel */}
      <ClassroomChatPanel
        isOpen={chatOpen}
        onClose={() => setChatOpen(false)}
        messages={chatMessages}
        onSendMessage={(msgText, fileAttachment) => {
          if (socketRef.current) {
            socketRef.current.emit("classroom-chat-message", {
              text: msgText,
              file: fileAttachment
            });
          }
        }}
        trustScore={trustScore}
        chatAllowed={isTeacher || (classroomSettings.allowStudentChat && (capabilities.chat?.allowed || trustScore >= 40))}
        disabledReason={!isTeacher && !classroomSettings.allowStudentChat ? "Chat Paused by Teacher" : ""}
        onOpenStepUp={() => {
          setStepUpReason("chat");
          setStepUpOpen(true);
        }}
        currentUserId={currentUserId}
        userName={userName}
      />

      {/* Layer 1 & 4 Teacher Continuous Trust Dashboard */}
      <TeacherTrustDashboard
        isOpen={teacherTrustDrawerOpen}
        onClose={() => setTeacherTrustDrawerOpen(false)}
        classroomSummary={classroomTrustSummary}
        threatAlerts={threatAlerts}
        onManualOverride={({ targetSocketId, newScore, reason, bypassCapabilities }) => {
          if (socketRef.current) {
            socketRef.current.emit("teacher-trust-override", {
              targetSocketId,
              newScore,
              reason,
              bypassCapabilities
            });
          }
          showToast(`Applied manual override for student score: ${newScore}`);
        }}
      />

      {/* Live Backend Configuration & Health Modal */}
      <BackendConfigModal
        isOpen={isBackendModalOpen}
        onClose={() => setIsBackendModalOpen(false)}
        onServerUpdated={() => {
          checkHealth();
          connectSocket(true);
        }}
      />

      {/* Classroom Resources Panel (Teacher Uploads, Student Downloads) */}
      <ClassroomFilePanel
        isOpen={filesOpen}
        onClose={() => setFilesOpen(false)}
        trustScore={trustScore}
        downloadAllowed={isTeacher || capabilities.download?.allowed || trustScore >= 75}
        isTeacher={isTeacher}
        files={classroomResources}
        onUploadFile={(newFile) => {
          if (!isTeacher) return;
          const fileItem = {
            id: "res_" + Date.now(),
            name: newFile.name,
            size: newFile.size,
            type: newFile.type,
            category: newFile.category,
            uploader: userName,
            uploaderRole: "teacher",
            dataUrl: newFile.dataUrl,
            uploadedAt: new Date().toISOString()
          };
          setClassroomResources((prev) => [fileItem, ...prev]);
          if (socketRef.current) {
            socketRef.current.emit("upload-classroom-resource", { file: newFile });
          }
          showToast(`✓ Uploaded "${newFile.name}" to Classroom!`);
        }}
        onDeleteFile={(fileId) => {
          if (!isTeacher) return;
          setClassroomResources((prev) => prev.filter((f) => f.id !== fileId));
          if (socketRef.current) {
            socketRef.current.emit("delete-classroom-resource", { fileId });
          }
          showToast("File removed from classroom resources");
        }}
        onOpenStepUp={() => {
          setStepUpReason("download");
          setStepUpOpen(true);
        }}
        onTriggerDownload={(file) => {
          if (socketRef.current) {
            socketRef.current.emit("request-file-download", { fileId: file.id, fileName: file.name });
          }
        }}
      />

      {/* Exam & Assessment Studio Modal (Teacher create/results, Student proctored taking) */}
      <ExamModeModal
        isOpen={examModalOpen}
        onClose={() => setExamModalOpen(false)}
        isTeacher={isTeacher}
        trustScore={trustScore}
        canSubmitExam={isTeacher || capabilities.exam_submit?.allowed || trustScore >= (activeExam?.minTrustScore || 70)}
        activeExam={activeExam}
        submissions={examSubmissions}
        mySubmission={myExamSubmission}
        onPublishExam={(examData) => {
          setActiveExam(examData);
          setExamSubmissions([]);
          if (socketRef.current) {
            socketRef.current.emit("publish-classroom-exam", { exam: examData, classroomId: cleanClassroomId });
          }
          showToast(`🚀 Exam "${examData.title}" launched to all students in room!`);
        }}
        onSubmitExam={({ examId, answers, trustScore: submitScore, violationsCount }) => {
          if (socketRef.current) {
            socketRef.current.emit("submit-classroom-exam", {
              examId,
              answers,
              trustScore: submitScore,
              violationsCount
            });
          }
          // Optimistic local scoring fallback
          const totalQ = activeExam?.questions?.length || 1;
          let autoScore = 0;
          activeExam?.questions?.forEach((q) => {
            const chosen = answers[q.id];
            const correct = q.correctOption || q.correct || "B";
            if (chosen && String(chosen).toUpperCase() === String(correct).toUpperCase()) {
              autoScore += (q.points || 1);
            }
          });
          const totalPts = activeExam?.questions?.reduce((acc, q) => acc + (q.points || 1), 0) || totalQ;
          const pct = Math.round((autoScore / totalPts) * 100);
          setMyExamSubmission({
            examId,
            score: autoScore,
            totalPossible: totalPts,
            percentage: pct,
            passed: pct >= 50,
            trustScore: submitScore,
            violationsCount,
            submittedAt: new Date().toISOString()
          });
          showToast(`✓ Exam submitted! Score: ${autoScore}/${totalPts} (${pct}%)`);
        }}
        onCloseExam={() => {
          if (socketRef.current) {
            socketRef.current.emit("close-classroom-exam");
          }
          setActiveExam((prev) => (prev ? { ...prev, isOpen: false } : null));
          showToast("Exam concluded");
        }}
        onOpenStepUp={() => {
          setStepUpReason("exam_submit");
          setStepUpOpen(true);
        }}
        onTabSwitchViolation={(type, meta) => {
          if (socketRef.current) {
            socketRef.current.emit("trust-activity-event", {
              eventType: type,
              metadata: meta
            });
          }
        }}
      />

      {/* Network Diagnostics, Latency (RTT) & Adaptive SFU Testing Modal */}
      <NetworkDiagnosticsModal
        isOpen={diagnosticsOpen}
        onClose={() => setDiagnosticsOpen(false)}
        qualityManager={qualityManagerRef.current}
        role={role}
        socketRef={socketRef}
      />

      {/* Cryptographic Hash-Chained Audit Ledger Modal */}
      <AuditTrailModal
        isOpen={auditModalOpen}
        onClose={() => setAuditModalOpen(false)}
        classroomId={cleanClassroomId}
      />

      {/* MOBILE PRESENTATION PICKER MODAL (When Android WebView lacks getDisplayMedia) */}
      {showMobilePresentModal && (
        <div className="leave-modal-overlay" onClick={() => setShowMobilePresentModal(false)}>
          <div className="leave-modal-card" onClick={(e) => e.stopPropagation()}>
            <div className="leave-modal-icon-wrap">
              <span className="leave-modal-icon">🖥️</span>
            </div>
            <h3 className="leave-modal-title">Present on Mobile</h3>
            <p className="leave-modal-desc">
              Android WebView does not support full-OS screen capture directly. You can present an image/slide live onto the classroom stage or switch to your rear camera to show a board/notebook!
            </p>
            <div className="leave-modal-actions">
              <label className="leave-modal-btn primary" style={{ cursor: "pointer", textAlign: "center" }}>
                <span>🖼️ Share Image / Slide Live</span>
                <input
                  type="file"
                  accept="image/*"
                  style={{ display: "none" }}
                  onChange={(e) => {
                    const file = e.target.files?.[0];
                    if (file) startImageSlideShare(file);
                  }}
                />
              </label>
              {hasMultipleCameras && (
                <button
                  type="button"
                  onClick={() => {
                    setShowMobilePresentModal(false);
                    switchCamera();
                  }}
                  className="leave-modal-btn warning"
                >
                  📷 Switch to {cameraFacingMode === "user" ? "Rear" : "Front"} Camera
                </button>
              )}
              <button
                type="button"
                onClick={() => setShowMobilePresentModal(false)}
                className="leave-modal-btn cancel"
              >
                ✕ Cancel
              </button>
            </div>
          </div>
        </div>
      )}

      {/* LEAVE CONFIRMATION MODAL */}
      {showLeaveConfirmModal && (
        <div className="leave-modal-overlay" onClick={() => setShowLeaveConfirmModal(false)}>
          <div className="leave-modal-card" onClick={(e) => e.stopPropagation()}>
            <div className="leave-modal-icon-wrap">
              <span className="leave-modal-icon">🚪</span>
            </div>

            <h3 className="leave-modal-title">
              {isTeacher ? "Leave or Conclude Classroom?" : "Leave Classroom Session?"}
            </h3>

            <p className="leave-modal-desc">
              {isTeacher
                ? "You are the Host (Teacher). You can conclude the class session for all students or exit while leaving the classroom open."
                : "Are you sure you want to exit the live classroom? Your video & audio connection will be disconnected."}
            </p>

            <div className="leave-modal-actions">
              {isTeacher ? (
                <>
                  <button
                    type="button"
                    onClick={endClassroomForAll}
                    className="leave-modal-btn danger"
                  >
                    🛑 End Class for Everyone
                  </button>
                  <button
                    type="button"
                    onClick={leaveClassroom}
                    className="leave-modal-btn warning"
                  >
                    🚪 Leave Class (Keep Room Open)
                  </button>
                  <button
                    type="button"
                    onClick={() => setShowLeaveConfirmModal(false)}
                    className="leave-modal-btn cancel"
                  >
                    ✕ Stay in Classroom
                  </button>
                </>
              ) : (
                <>
                  <button
                    type="button"
                    onClick={leaveClassroom}
                    className="leave-modal-btn danger"
                  >
                    🚪 Confirm & Leave Class
                  </button>
                  <button
                    type="button"
                    onClick={() => setShowLeaveConfirmModal(false)}
                    className="leave-modal-btn primary"
                  >
                    ✓ Stay in Class
                  </button>
                </>
              )}
            </div>
          </div>
        </div>
      )}
    </div>
  );
}

export default Classroom;