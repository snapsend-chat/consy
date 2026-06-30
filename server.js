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

async function getUserDataById(id) {
  const usersObj = (await db.ref(usersRef).once("value"));
  if(!usersObj.exists()) return {};
  const usersList = Object.values(usersObj.val());
  const filteredUser = usersList.find(u => u.userId == id);
  return filteredUser || {};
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
  const maxPost = Math.min(10, Object.keys((await db.ref(postsRef).once("value")).val()).length);
  const postsObj = await db.ref(postsRef).once("value");
  if (!postsObj.exists()) return [];
  const postList = Object.values(postsObj.val());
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

app.listen(port, "0.0.0.0", () => {
  console.log("Server listening on http://0.0.0.0:"+port);
});
