import { randomBytes } from 'node:crypto'
import mongoose from 'mongoose'

const { MongoClient } = mongoose.mongo
export const { ObjectId } = mongoose.mongo

/** Defaults to the MongoDB of docker-compose.dev.yml. */
const SERVER_URI =
  process.env.TEST_MONGODB_URI ?? 'mongodb://admin:changeme@127.0.0.1:27017/?authSource=admin'

export function databaseUri(name, host) {
  const uri = new URL(SERVER_URI)
  uri.pathname = `/${name}`
  if (host) uri.host = host
  return uri.toString()
}

export function mongoAddress() {
  const { hostname, port } = new URL(SERVER_URI)
  return { host: hostname, port: Number(port || 27017) }
}

export function connectToMongo() {
  return new MongoClient(SERVER_URI, { serverSelectionTimeoutMS: 5000 }).connect()
}

/** A database of its own for each test file, so files can run side by side. */
export async function createDatabase() {
  const client = await connectToMongo()
  const name = `e2e_${randomBytes(6).toString('hex')}`
  const db = client.db(name)
  return {
    db,
    name,
    uri: databaseUri(name),
    async drop() {
      await db.dropDatabase()
      await client.close()
    },
  }
}
