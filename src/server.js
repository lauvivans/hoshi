import { app } from './app.js'
import { migrate } from './db.js'

await migrate()
const port = process.env.PORT ?? 3000
app.listen(port, '127.0.0.1', (error) => {
  if (error) throw error
  console.log(`Hoshi running at http://localhost:${port}`)
})
