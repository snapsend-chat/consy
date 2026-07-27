require('dotenv').config();
var admin = require("firebase-admin");
const express = require("express");
const cors = require("cors");
const app = express();
const multer = require('multer');
const { createClient } = require('@supabase/supabase-js');
const path = require('path');

const port = 3000;
app.use(express.json());
app.use(cors());
const { svn } = require("./consySvn.js");
const { log } = require('console');

const supabase = createClient(
  process.env.SUPABASE_URL,
  process.env.SUPABASE_SERVICE_ROLE_KEY
);
const upload = multer({ 
  storage: multer.memoryStorage(),
  limits: { fileSize: 20 * 1024 * 1024, files: 10 }
});

const BUCKET = 'avatar';

async function uploadBuffer(file, folder) {
  const safeName = file.originalname.replace(/\s+/g, '_');
  const filePath = `${folder}/${Date.now()}-${safeName}`;

  const { error } = await supabase.storage
    .from(BUCKET)
    .upload(filePath, file.buffer, {
      contentType: file.mimetype,
      upsert: false
    });

  if (error) throw error;

  const { data } = supabase.storage.from(BUCKET).getPublicUrl(filePath);
  return { name: file.originalname, path: filePath, url: data.publicUrl };
}

/*
admin.initializeApp({
  credential: admin.credential.cert(serviceAccount),
  databaseURL: "https://consy-a107b-default-rtdb.firebaseio.com"
});
*/

admin.initializeApp({
  credential: admin.credential.cert({
    type: process.env.TYPE,
    projectId: process.env.PROJECT_ID,
    privateKeyId: process.env.PRIVATE_KEY_ID,
    privateKey: process.env.PRIVATE_KEY.replace(/\\n/g, "\n"),
    clientEmail: process.env.CLIENT_EMAIL,
    clientId: process.env.CLIENT_ID,
    authUri: process.env.AUTH_URI,
    tokenUri: process.env.TOKEN_URI,
    authProviderX509CertUrl: process.env.AUTH_PROVIDER_X509_CERT_URL,
    clientX509CertUrl: process.env.CLIENT_X509_CERT_URL,
    universeDomain: process.env.UNIVERSE_DOMAIN,
  }),
  databaseURL: "https://consy-a107b-default-rtdb.firebaseio.com",
});

const db = admin.database();
const usersRef = "users";
const postsRef = "posts";
const commentRef = "comments";
const chatRef = "chats";

async function fetchChatBud(mid) {
  const chats = new Map();
  const usersObj = (await db.ref(usersRef).once("value"));
  if(!usersObj.exists()) return [];
  const usersList = Object.values(usersObj.val());

  const addChat = (chat) => {
    if (!chat) return;
    const members = Array.isArray(chat.memberIds)
      ? chat.memberIds
      : Object.keys(chat.members || {});
    if (!members.includes(mid)) return;
    const otherUserId = members.find((memberId) => memberId !== mid);
    const otherUser = usersList.find((user) => user.userId === otherUserId);
    chats.set(chat.chatId, {
      ...chat,
      memberIds: members,
      otherUser: publicUserData(otherUser || {}),
    });
  };

  const chatsObj = await db.ref(chatRef).once("value");
  if (chatsObj.exists()) {
    Object.entries(chatsObj.val() || {}).forEach(([id, chat]) => {
      addChat({ chatId: id, ...chat });
    });
  }

  const notMe = usersList.filter((user) => user.userId !== mid);
  for (const user of notMe) {
    if (user?.followers && user.followers[mid]) {
      const id = chatIdForUsers(user.userId, mid);
      const checkBud = await db.ref(`${chatRef}/${id}`).once("value");
      if (checkBud.exists()) {
        addChat({ chatId: id, ...checkBud.val() });
      } else {
        const now = Date.now();
        const chat = {
          chatId: id,
          members: {
            [mid]: true,
            [user.userId]: true
          },
          memberIds: [mid, user.userId],
          createdAt: now,
          updatedAt: now,
          lastMessage: ""
        };
        await db.ref(`${chatRef}/${id}`).set(chat);
        addChat(chat);
      }
    }
  }

  return Array.from(chats.values())
    .sort((a, b) => (b.updatedAt || b.createdAt || 0) - (a.updatedAt || a.createdAt || 0));
}

async function getUserDataById(id) {
  const usersObj = (await db.ref(usersRef).once("value"));
  if(!usersObj.exists()) return {};
  const usersList = Object.values(usersObj.val());
  const filteredUser = usersList.find(u => u.userId == id);
  return filteredUser || {};
}

function chatIdForUsers(userId, targetUserId) {
  return `${(userId + targetUserId).split("").sort().join("")}`;
}

function publicUserData(user) {
  const { password, ...rest } = user || {};
  return rest;
}

async function fetchUsersToAdd(userId) {
  const usersObj = await db.ref(usersRef).once("value");
  if (!usersObj.exists()) return [];

  const usersList = Object.values(usersObj.val() || {});
  
  return usersList
    .filter((user) => {
      if (!user || !user.userId) return false;
      if (user.userId === userId) return false;
      return !(user.followers && user.followers[userId]);
    })
    .map(publicUserData)
    .sort((a, b) => String(a.name || "").localeCompare(String(b.name || "")));
}

async function addFriend(userId, targetUserId) {
  if (!userId || !targetUserId) {
    return { code: 400, message: "userId and targetUserId are required" };
  }

  if (userId === targetUserId) {
    return { code: 400, message: "You cannot add yourself as a friend" };
  }

  const [user, targetUser] = await Promise.all([
    getUserDataById(userId),
    getUserDataById(targetUserId)
  ]);

  if (!user.userId || !targetUser.userId) {
    return { code: 404, message: "User not found" };
  }

  const chatId = chatIdForUsers(userId, targetUserId);
  const now = Date.now();
  const updates = {};
  updates[`${usersRef}/${targetUserId}/followers/${userId}`] = userId;

  const chatSnap = await db.ref(`${chatRef}/${chatId}`).once("value");
  if (!chatSnap.exists()) {
    updates[`${chatRef}/${chatId}`] = {
      chatId,
      members: {
        [userId]: true,
        [targetUserId]: true
      },
      memberIds: [userId, targetUserId],
      createdAt: now,
      updatedAt: now,
      lastMessage: ""
    };
  }

  await db.ref().update(updates);
  return { code: 200, message: "Friend added", chatId };
}

function chatMemberIds(chat) {
  return Array.isArray(chat?.memberIds)
    ? chat.memberIds
    : Object.keys(chat?.members || {});
}

async function getChatForUser(chatId, userId) {
  if (!chatId || !userId) {
    return { code: 400, message: "chatId and userId are required" };
  }

  const chatSnap = await db.ref(`${chatRef}/${chatId}`).once("value");
  if (!chatSnap.exists()) {
    return { code: 404, message: "Chat not found" };
  }

  const chat = { chatId, ...chatSnap.val() };
  const members = chatMemberIds(chat);
  if (!members.includes(userId)) {
    return { code: 403, message: "You are not a member of this chat" };
  }

  return { code: 200, chat: { ...chat, memberIds: members } };
}

async function fetchChatMessages(chatId, userId) {
  const chatResult = await getChatForUser(chatId, userId);
  if (chatResult.code !== 200) return chatResult;

  const messagesSnap = await db.ref(`${chatRef}/${chatId}/messages`).once("value");
  const messages = messagesSnap.exists()
    ? Object.entries(messagesSnap.val() || {}).map(([messageId, message]) => ({
        messageId,
        ...message
      }))
    : [];

  messages.sort((a, b) => (a.createdAt || 0) - (b.createdAt || 0));
  return { code: 200, chat: chatResult.chat, messages };
}

async function sendChatMessage({ chatId, senderId, text }) {
  const cleanText = String(text || "").trim();
  if (!cleanText) {
    return { code: 400, message: "Message cannot be empty" };
  }

  const chatResult = await getChatForUser(chatId, senderId);
  if (chatResult.code !== 200) return chatResult;

  const members = chatResult.chat.memberIds;
  const now = Date.now();
  const messageRef = db.ref(`${chatRef}/${chatId}/messages`).push();
  const message = {
    messageId: messageRef.key,
    chatId,
    senderId,
    text: cleanText,
    type: "text",
    createdAt: now,
    status: "sent"
  };

  const updates = {};
  updates[`${chatRef}/${chatId}/messages/${messageRef.key}`] = message;
  updates[`${chatRef}/${chatId}/lastMessage`] = cleanText;
  updates[`${chatRef}/${chatId}/lastMessageAt`] = now;
  updates[`${chatRef}/${chatId}/lastMessageSenderId`] = senderId;
  updates[`${chatRef}/${chatId}/updatedAt`] = now;

  members
    .filter((memberId) => memberId !== senderId)
    .forEach((memberId) => {
      const currentUnread = Number(chatResult.chat.unreadCounts?.[memberId] || 0);
      updates[`${chatRef}/${chatId}/unreadCounts/${memberId}`] = currentUnread + 1;
    });
  updates[`${chatRef}/${chatId}/unreadCounts/${senderId}`] = 0;

  await db.ref().update(updates);
  return { code: 200, message };
}

async function markChatRead(chatId, userId) {
  const chatResult = await getChatForUser(chatId, userId);
  if (chatResult.code !== 200) return chatResult;

  await db.ref(`${chatRef}/${chatId}/unreadCounts/${userId}`).set(0);
  return { code: 200, message: "Chat marked as read" };
}

async function handlePostComments(postId) {
  let wholeComment = [];
  const commentObj = (await db.ref(commentRef).once("value"));
  if(!commentObj.exists()) return [];
  const commentListV = Object.values(commentObj.val());
  const commentListK = Object.keys(commentObj.val());
  const cc = commentListK.find(l => l == postId);
  if(!cc) return [];
  const comments = Object.values(commentObj.val()[cc]);
  for(let i in comments) {
    const comment = comments[i];
    const user = await getUserDataById(comment.userId);
    wholeComment.push({...comment, user: user});
  }
  return wholeComment;
}
//handlePostComments("-OwCNLQcCfuvMBDFPEFP").then(r => console.log(r))
function verifySvn(usvn) {
  const m = svn.find(s => s.id == usvn);
  return m;
}

async function checkIfSvnIsUsed(s) {
  const usersObj = (await db.ref(usersRef).once("value"));
  if(!usersObj.exists()) return {};
  const usersList = Object.values(usersObj.val());
  if(!verifySvn(s)) return { code: 403, message: "Invalid svn" };
  const mi = usersList.find(l => l.portalID == s);
  return { code: mi ? 404 : 200, message: mi ? "SVN has been used" : "Free to use" };
}

async function fetchHomeFeeds() {
  let posts = [];
  const postsObj = await db.ref(postsRef).once("value");
  if (!postsObj.exists()) return [];
  const postsValue = postsObj.val() || {};
  const maxPost = Math.min(10, Object.keys(postsValue).length);
  if (maxPost === 0) return [];
  const postList = Object.values(postsValue);
  const used = new Set();
  while (posts.length < maxPost) {
    const index = Math.floor(Math.random() * postList.length);
    if (used.has(index)) continue;
    used.add(index);
    const post = postList[index];
    const author = await getUserDataById(post.authorId);
    posts.push({
      ...post,
      user: author
    });
  }
  return posts;
}

async function fetchUserPosts(userId) {
  if (!userId) {
    return { code: 400, message: "userId is required" };
  }

  const postsObj = await db.ref(postsRef).once("value");
  if (!postsObj.exists()) return { code: 200, posts: [] };

  const author = await getUserDataById(userId);
  const posts = Object.values(postsObj.val() || {})
    .filter((post) => post && post.authorId === userId)
    .sort((a, b) => Number(b.createdAt || 0) - Number(a.createdAt || 0))
    .map((post) => ({
      ...post,
      user: author
    }));

  return { code: 200, posts };
}

app.post('/api/upload-multiple', upload.array('files', 10), async (req, res) => {
  const folder = req.body.folder || "posts";
  try {
    if (!req.files || req.files.length === 0) {
      return res.status(400).json({ error: 'No files uploaded' });
    }
    const results = await Promise.all(
      req.files.map(file => uploadBuffer(file, folder))
    );
    res.json({ uploaded: results.length, files: results });
  } catch (err) {
    console.error(err);
    res.status(500).json({ error: err.message });
  }
});

app.post("/api/upload-single", upload.single("files"), async (req, res) => {
  const folder = req.body.folder || "posts";
  try {
    console.log(req.file)
    if (!req.file) {
      return res.status(400).json({ error: 'No file uploaded' });
    }
    const results = await uploadBuffer(req.file, folder);
    res.json({ file: results });
  } catch (err) {
    console.error(err);
    res.status(500).json({ error: err.message });
  }
})

app.get("/api/users-to-add", async (req, res) => {
  const { userId } = req.query;
  try {
    if (!userId) {
      return res.status(400).json({ code: 400, message: "userId is required" });
    }
    const users = await fetchUsersToAdd(userId);
    res.status(200).json(users);
  } catch (err) {
    console.log("Error occurred: ", err);
    res.status(500).json({ code: 500, message: err.message || err });
  }
});

app.post("/api/add-friend", async (req, res) => {
  const { userId, targetUserId } = req.body;
  try {
    const response = await addFriend(userId, targetUserId);
    res.status(response.code).json(response);
  } catch (err) {
    console.log("Error occurred: ", err);
    res.status(500).json({ code: 500, message: err.message || err });
  }
});

app.get("/api/chats", async (req, res) => {
  const { userId } = req.query;
  try {
    if (!userId) {
      return res.status(400).json({ code: 400, message: "userId is required" });
    }
    const chats = await fetchChatBud(userId);
    res.status(200).json(chats);
  } catch (err) {
    console.log("Error occurred: ", err);
    res.status(500).json({ code: 500, message: err.message || err });
  }
});

app.get("/api/chat-messages", async (req, res) => {
  const { chatId, userId } = req.query;
  try {
    const response = await fetchChatMessages(chatId, userId);
    res.status(response.code).json(response);
  } catch (err) {
    console.log("Error occurred: ", err);
    res.status(500).json({ code: 500, message: err.message || err });
  }
});

app.post("/api/send-message", async (req, res) => {
  try {
    const response = await sendChatMessage(req.body);
    res.status(response.code).json(response);
  } catch (err) {
    console.log("Error occurred: ", err);
    res.status(500).json({ code: 500, message: err.message || err });
  }
});

app.post("/api/mark-chat-read", async (req, res) => {
  const { chatId, userId } = req.body;
  try {
    const response = await markChatRead(chatId, userId);
    res.status(response.code).json(response);
  } catch (err) {
    console.log("Error occurred: ", err);
    res.status(500).json({ code: 500, message: err.message || err });
  }
});

app.post("/api/fetch-comments", async (req, res) => {
  const { postId } = req.body;
  try {
    const comments = await handlePostComments(postId);
    res.status(200).json(comments);
  } catch(err) {
    console.log("Error occurred: ", err);
    res.status(500).json({ code: 500, message: err });
  }
})

app.post("/api/verify-svn", async (req, res) => {
  const { svnId } = req.body;
  try {
    const isUsed = await checkIfSvnIsUsed(svnId);
    res.status(isUsed.code).json(isUsed);
  } catch(err) {
    console.log("Error occurred: ", err);
    res.status(500).json({ code: 500, message: err });
  }
})

app.get("/api/home-feeds", async (req, res) => {
  try {
    const response = await fetchHomeFeeds();
    res.status(200).json(response);
  } catch (err) {
    console.log("Error occurred: ", err);
    res.status(500).json({ code: 500, message: err })
  }
})

app.get("/api/user-posts", async (req, res) => {
  const { userId } = req.query;
  try {
    const response = await fetchUserPosts(userId);
    res.status(response.code).json(response);
  } catch (err) {
    console.log("Error occurred: ", err);
    res.status(500).json({ code: 500, message: err.message || err });
  }
})

app.listen(port, "0.0.0.0", () => {
  console.log("Server listening on http://0.0.0.0:"+port);
});
