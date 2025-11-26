// BookVibe server (A10-style)
require('dotenv').config();
const express = require('express');
const cors = require('cors');
const { MongoClient, ServerApiVersion, ObjectId } = require('mongodb');
const admin = require('firebase-admin');

const app = express();
const port = process.env.PORT || 5050;

// Initialize Firebase Admin from base64 env var (FIREBASE_SERVICE_KEY)
try {
  if (process.env.FIREBASE_SERVICE_KEY) {
    const decoded = Buffer.from(process.env.FIREBASE_SERVICE_KEY, 'base64').toString('utf8');
    const serviceAccount = JSON.parse(decoded);
    admin.initializeApp({ credential: admin.credential.cert(serviceAccount) });
  } else {
    console.warn('No FIREBASE_SERVICE_KEY env var set — Firebase Admin not initialized');
  }
} catch (err) {
  console.error('Error parsing FIREBASE_SERVICE_KEY:', err);
}

app.use(cors());
app.use(express.json());

const verifyFireBaseToken = async (req, res, next) => {
  const authorization = req.headers.authorization;
  if (!authorization) return res.status(401).send({ message: 'unauthorized access' });
  const token = authorization.split(' ')[1];
  try {
    const decoded = await admin.auth().verifyIdToken(token);
    req.token_email = decoded.email;
    next();
  } catch (err) {
    return res.status(401).send({ message: 'unauthorized access' });
  }
};

const uri = `mongodb+srv://${process.env.MONGO_USER}:${process.env.MONGO_PASS}@cluster0.636pevp.mongodb.net/bookVibeDB?retryWrites=true&w=majority&appName=Cluster0`;

const client = new MongoClient(uri, {
  serverApi: {
    version: ServerApiVersion.v1,
    strict: true,
    deprecationErrors: true,
  },
});

app.get('/', (req, res) => res.send('BookVibe server is running'));

async function run() {
  try {
    // connect when starting the server (optional)
    // await client.connect();

    const database = client.db(process.env.MONGO_DB || process.env.DB_NAME || 'bookVibeDB');
    const usersCollection = database.collection('users');
    const booksCollection = database.collection('books');

    // Create user (idempotent)
    app.post('/users', async (req, res) => {
      const newUser = req.body;
      const email = newUser?.email;
      if (!email) return res.status(400).send({ message: 'Email required' });

      const existing = await usersCollection.findOne({ email });
      if (existing) return res.send({ message: 'User already exists' });
      const result = await usersCollection.insertOne(newUser);
      res.send(result);
    });

    // Create book (owner must match token)
    app.post('/books', verifyFireBaseToken, async (req, res) => {
      const userEmail = req.token_email;
      const book = req.body;
      if (!book) return res.status(400).send({ message: 'Book data required' });
      if (book.ownerEmail && book.ownerEmail !== userEmail)
        return res.status(403).send({ message: 'Email mismatch with token' });
      book.ownerEmail = userEmail;
      const result = await booksCollection.insertOne(book);
      res.send(result);
    });

    // Get user's own books
    app.get('/books/my-books', verifyFireBaseToken, async (req, res) => {
      const userEmail = req.token_email;
      const cursor = booksCollection.find({ ownerEmail: userEmail });
      const result = await cursor.toArray();
      res.send(result);
    });

    // Get all books
    app.get('/books', async (req, res) => {
      const cursor = booksCollection.find();
      const result = await cursor.toArray();
      res.send(result);
    });

    // Search books
    app.get('/books/search', async (req, res) => {
      const { q } = req.query;
      if (!q) return res.status(400).send({ message: 'Search query required' });
      try {
        const cursor = booksCollection.find({ title: { $regex: q, $options: 'i' } });
        const result = await cursor.toArray();
        res.send(result);
      } catch (err) {
        res.status(400).send({ message: 'Search failed' });
      }
    });

    // Get single book
    app.get('/books/:id', async (req, res) => {
      const { id } = req.params;
      try {
        const book = await booksCollection.findOne({ _id: new ObjectId(id) });
        if (!book) return res.status(404).send({ message: 'Book not found' });
        res.send(book);
      } catch (err) {
        res.status(400).send({ message: 'Invalid book ID' });
      }
    });

    // Update book (owner only)
    app.put('/books/:id', verifyFireBaseToken, async (req, res) => {
      const { id } = req.params;
      const userEmail = req.token_email;
      try {
        const book = await booksCollection.findOne({ _id: new ObjectId(id) });
        if (!book) return res.status(404).send({ message: 'Book not found' });
        if (book.ownerEmail !== userEmail)
          return res.status(403).send({ message: 'You can only edit your own books' });
        const updated = req.body;
        const result = await booksCollection.updateOne(
          { _id: new ObjectId(id) },
          { $set: updated }
        );
        res.send(result);
      } catch (err) {
        res.status(400).send({ message: 'Invalid request' });
      }
    });

    // Delete book (owner only)
    app.delete('/books/:id', verifyFireBaseToken, async (req, res) => {
      const { id } = req.params;
      const userEmail = req.token_email;
      try {
        const book = await booksCollection.findOne({ _id: new ObjectId(id) });
        if (!book) return res.status(404).send({ message: 'Book not found' });
        if (book.ownerEmail !== userEmail)
          return res.status(403).send({ message: 'You can only delete your own books' });
        const result = await booksCollection.deleteOne({ _id: new ObjectId(id) });
        res.send(result);
      } catch (err) {
        res.status(400).send({ message: 'Invalid request' });
      }
    });

    // Toggle favorite
    app.patch('/books/:id/favorite', verifyFireBaseToken, async (req, res) => {
      const { id } = req.params;
      const userEmail = req.token_email;
      try {
        const bookId = new ObjectId(id);
        const book = await booksCollection.findOne({ _id: bookId });
        if (!book) return res.status(404).send({ message: 'Book not found' });

        const isFavorite = book.isFavoriteBy?.includes(userEmail);
        let bookResult, userResult;
        if (isFavorite) {
          bookResult = await booksCollection.updateOne(
            { _id: bookId },
            { $pull: { isFavoriteBy: userEmail } }
          );
          userResult = await usersCollection.updateOne(
            { email: userEmail },
            { $pull: { favorites: bookId } }
          );
        } else {
          bookResult = await booksCollection.updateOne(
            { _id: bookId },
            { $addToSet: { isFavoriteBy: userEmail } }
          );
          userResult = await usersCollection.updateOne(
            { email: userEmail },
            { $addToSet: { favorites: bookId } },
            { upsert: false }
          );
        }
        res.send({ bookResult, userResult });
      } catch (err) {
        console.error('Favorite toggle error:', err);
        res.status(400).send({ message: 'Invalid request' });
      }
    });

    console.log('Pinged your deployment. You successfully connected to MongoDB!');
  } catch (connErr) {
    console.error('MongoDB connection error:', connErr);
    throw connErr;
  } finally {
    // leave client open for reuse
  }
}

run().catch(console.dir);

app.listen(port, () => {
  console.log(`BookVibe server is running on port: ${port}`);
});
