import express from 'express'
import cors from 'cors'
import { TelegramClient, Api } from 'telegram'
import { StringSession } from 'telegram/sessions/index.js'
import fs from 'fs'
import path from 'path'

const app = express()
app.use(cors())
app.use(express.json({ limit: '100mb' }))

const PORT = process.env.PORT || 3002
const HOST = '0.0.0.0'
const SESSION_FILE = path.join(process.cwd(), 'telegram_session.json')

let client = null
let currentAuthSession = null

function loadSavedConfig() {
  if (process.env.TELEGRAM_SESSION && process.env.TELEGRAM_API_ID && process.env.TELEGRAM_API_HASH) {
    return {
      session: process.env.TELEGRAM_SESSION,
      apiId: Number(process.env.TELEGRAM_API_ID),
      apiHash: process.env.TELEGRAM_API_HASH,
    }
  }

  try {
    if (fs.existsSync(SESSION_FILE)) {
      return JSON.parse(fs.readFileSync(SESSION_FILE, 'utf8'))
    }
  } catch (e) {
    console.error('Error loading config file:', e)
  }
  return {
    session: '1AQAOMTQ5LjE1NC4xNzUuNTMBuwxKmVuP/85BJfWj5ZGYnOq/QAj2Df/KNH1jla/fMdC8lKfe10YVt4yNrLN6t7HIeFH/xz2oQsMGwc01gpgvZlflNrm/JO//nUu14bR5Uu3/3xTiMvQvNdqG3Tl+vn3i5Rtpo3rehqDFmh7F/rjNU/8jbzWP7MOCOjB9gwSykHMcZhcFBilBo0HtmXpsuotSkI/mmeXWQeX3PDcZxXP3s/e+o3Cbn6o/+M9hG8ypXMASS6ISpIa3NiGuxmOgS8oUVS8sX6nlCVHcwgXNcqwyShYxGUP/7GXHEAT+k00ysVNwMBriTbffFHsTEQ8e+muZ6eJFGXg2Ps1YhP49vGyoMKw=',
    apiId: 33669009,
    apiHash: '175954370e4f04ccabc3bc6fa2241e3c',
  }
}

function saveSavedConfig(data) {
  try {
    fs.writeFileSync(SESSION_FILE, JSON.stringify(data, null, 2), 'utf8')
  } catch (e) {
    console.error('Error saving config file:', e)
  }
}

async function getConnectedClient() {
  const config = loadSavedConfig()
  if (!config.session || !config.apiId || !config.apiHash) {
    return null
  }

  if (client && client.connected) {
    return client
  }

  const stringSession = new StringSession(config.session)
  client = new TelegramClient(stringSession, Number(config.apiId), config.apiHash, {
    connectionRetries: 5,
  })

  try {
    await client.connect()
    console.log(' Connected to Telegram MTProto Client via TCP.')
    return client
  } catch (e) {
    console.error(' Failed to connect Telegram client:', e)
    client = null
    return null
  }
}

async function autoCleanBotHistory(activeClient, cleanBot) {
  try {
    await activeClient.invoke(
      new Api.messages.DeleteHistory({
        peer: cleanBot,
        maxId: 0,
        revoke: true,
      })
    )
    console.log(` Automatically cleared chat history with @${cleanBot} to keep personal Telegram clean.`)
  } catch (e) {
    console.warn('AutoClean History warning:', e.message)
  }
}

// GET Status / Health check
app.get('/', (req, res) => {
  res.json({ status: 'ok', service: 'TeleMusic Telegram Engine 24/7' })
})

app.get('/api/telegram/status', async (req, res) => {
  const config = loadSavedConfig()
  res.json({
    isConnected: !!(config.session && config.apiId && config.apiHash),
    apiId: config.apiId || '',
    apiHash: config.apiHash || '',
  })
})

// POST Start Auth Flow (Send SMS Code)
app.post('/api/telegram/send-code', async (req, res) => {
  try {
    const { phone, apiId, apiHash } = req.body
    if (!phone || !apiId || !apiHash) {
      return res.status(400).json({ error: 'Se requiere Número de teléfono, API ID y API Hash de my.telegram.org.' })
    }

    const numApiId = Number(apiId)
    if (isNaN(numApiId)) {
      return res.status(400).json({ error: 'API ID debe ser un número válido.' })
    }

    const stringSession = new StringSession('')
    client = new TelegramClient(stringSession, numApiId, apiHash, {
      connectionRetries: 5,
    })

    await client.connect()

    const result = await client.invoke(
      new Api.auth.SendCode({
        phoneNumber: phone.trim(),
        apiId: numApiId,
        apiHash: apiHash.trim(),
        settings: new Api.CodeSettings({}),
      })
    )

    currentAuthSession = {
      phone: phone.trim(),
      phoneCodeHash: result.phoneCodeHash,
      apiId: numApiId,
      apiHash: apiHash.trim(),
    }

    res.json({ success: true, message: 'Código enviado a tu app de Telegram / SMS.' })
  } catch (err) {
    console.error('SendCode Error:', err)
    res.status(400).json({ error: err.errorMessage || err.message || 'API ID o número inválido.' })
  }
})

// POST Verify Code
app.post('/api/telegram/verify-code', async (req, res) => {
  try {
    const { code, password } = req.body
    if (!code) {
      return res.status(400).json({ error: 'Código de verificación requerido' })
    }

    if (!currentAuthSession || !client) {
      return res.status(400).json({ error: 'Sesión de autenticación no iniciada' })
    }

    try {
      await client.invoke(
        new Api.auth.SignIn({
          phoneNumber: currentAuthSession.phone,
          phoneCodeHash: currentAuthSession.phoneCodeHash,
          phoneCode: code.trim(),
        })
      )
    } catch (signInErr) {
      if (signInErr.message && signInErr.message.includes('SESSION_PASSWORD_NEEDED')) {
        if (!password) {
          return res.status(401).json({ requires2FA: true, error: 'Se requiere contraseña de 2 Pasos (2FA)' })
        }
        await client.signInWithPassword(
          {
            apiId: currentAuthSession.apiId,
            apiHash: currentAuthSession.apiHash,
          },
          password
        )
      } else {
        throw signInErr
      }
    }

    const savedSessionStr = client.session.save()
    saveSavedConfig({
      session: savedSessionStr,
      apiId: currentAuthSession.apiId,
      apiHash: currentAuthSession.apiHash,
    })

    res.json({ success: true, isConnected: true })
  } catch (err) {
    console.error('Verify error:', err)
    res.status(400).json({ error: err.errorMessage || err.message || 'Código incorrecto' })
  }
})

// STEP 1: Search @DeezerMusicBot in Telegram and extract Callback Buttons + Text options
app.post('/api/telegram/search-bot', async (req, res) => {
  try {
    const { query, bot = 'DeezerMusicBot' } = req.body
    if (!query) return res.status(400).json({ error: 'Consulta de búsqueda requerida' })

    const activeClient = await getConnectedClient()
    if (!activeClient || !activeClient.connected) {
      return res.status(401).json({ error: 'Debes conectar tu cuenta de Telegram primero.' })
    }

    const cleanBot = bot.replace('@', '')
    console.log(`Sending search query "${query}" to @${cleanBot}...`)

    const sentMsg = await activeClient.sendMessage(cleanBot, { message: query })

    // Poll for search results message from @DeezerMusicBot
    const startTime = Date.now()
    let responseMsg = null

    while (Date.now() - startTime < 35000) {
      await new Promise((r) => setTimeout(r, 1000))
      const messages = await activeClient.getMessages(cleanBot, { limit: 5 })
      for (const msg of messages) {
        if (msg.id > sentMsg.id && !msg.out) {
          responseMsg = msg
          break
        }
      }
      if (responseMsg) break
    }

    if (!responseMsg) {
      return res.status(404).json({ error: `El bot @${cleanBot} no respondió a tiempo.` })
    }

    const botText = responseMsg.message || ''
    const results = []
    let btnIndex = 1

    // 1. Extract Inline Keyboard Buttons
    if (responseMsg.replyMarkup && responseMsg.replyMarkup.rows) {
      for (const row of responseMsg.replyMarkup.rows) {
        if (row.buttons) {
          for (const btn of row.buttons) {
            const btnText = btn.text || ''
            if (btnText.trim()) {
              let callbackHex = ''
              if (btn.data) {
                callbackHex = Buffer.from(btn.data).toString('hex')
              }

              results.push({
                index: btnIndex,
                command: `Opción ${btnIndex}`,
                title: btnText.trim(),
                botMsgId: responseMsg.id,
                callbackDataHex: callbackHex,
              })
              btnIndex++
            }
          }
        }
      }
    }

    // 2. Parse text lines if no inline buttons were found
    if (results.length === 0) {
      const lines = botText.split('\n')
      for (const line of lines) {
        const trimmed = line.trim()
        if (!trimmed) continue

        const matchCmd = trimmed.match(/^(?:(?:\/)?(\d+)|(\d+)[.\)-])\s*(.+)/i)
        if (matchCmd) {
          const titleText = matchCmd[3].trim().replace(/^[-:\s]+/, '')
          results.push({
            index: btnIndex,
            command: `Opción ${btnIndex}`,
            title: titleText,
            botMsgId: responseMsg.id,
            textQuery: titleText,
          })
          btnIndex++
        }
      }
    }

    console.log(`Parsed ${results.length} interactive options from @${cleanBot}'s reply.`)

    res.json({
      success: true,
      botName: `@${cleanBot}`,
      rawBotResponse: botText,
      results,
    })
  } catch (err) {
    console.error('Search Bot Error:', err)
    res.status(500).json({ error: err.message || 'Error al comunicarse con el bot de Telegram.' })
  }
})

// STEP 2: HIGH-SPEED DIRECT BINARY MP3 STREAMING WITH AUTOCLEAN CHAT HISTORY
app.post('/api/telegram/select-track', async (req, res) => {
  try {
    const { option, bot = 'DeezerMusicBot' } = req.body
    if (!option) return res.status(400).json({ error: 'Opción de selección requerida' })

    const activeClient = await getConnectedClient()
    if (!activeClient || !activeClient.connected) {
      return res.status(401).json({ error: 'Debes conectar tu cuenta de Telegram primero.' })
    }

    const cleanBot = bot.replace('@', '')

    let maxInitialMsgId = 0
    try {
      const existingMsgs = await activeClient.getMessages(cleanBot, { limit: 5 })
      if (existingMsgs && existingMsgs.length > 0) {
        maxInitialMsgId = Math.max(...existingMsgs.map((m) => m.id))
      }
    } catch (e) {
      console.warn('Could not fetch initial message ID:', e)
    }

    if (option.callbackDataHex && option.botMsgId) {
      console.log(`Triggering Callback Button on Msg ${option.botMsgId}...`)
      const buttonDataBuffer = Buffer.from(option.callbackDataHex, 'hex')

      try {
        await activeClient.invoke(
          new Api.messages.GetBotCallbackAnswer({
            peer: cleanBot,
            msgId: Number(option.botMsgId),
            data: buttonDataBuffer,
          })
        )
      } catch (cbErr) {
        console.warn('Callback Answer Warning (fallback to message query):', cbErr.message)
        await activeClient.sendMessage(cleanBot, { message: option.title || option.command })
      }
    } else {
      console.log(`Sending selection text "${option.title || option.command}" to @${cleanBot}...`)
      await activeClient.sendMessage(cleanBot, { message: option.title || option.command })
    }

    // Poll for media message
    const startTime = Date.now()
    let targetMediaMsg = null

    while (Date.now() - startTime < 45000) {
      await new Promise((r) => setTimeout(r, 1000))

      const messages = await activeClient.getMessages(cleanBot, { limit: 8 })
      for (const msg of messages) {
        if (!msg.out && msg.media && (msg.media.document || msg.media.audio)) {
          if (maxInitialMsgId === 0 || msg.id > maxInitialMsgId) {
            targetMediaMsg = msg
            break
          }
        }
      }
      if (targetMediaMsg) break
    }

    if (!targetMediaMsg) {
      return res.status(404).json({ error: `El bot @${cleanBot} no envió el archivo MP3 correspondiente a la opción elegida.` })
    }

    let title = option.title || 'Canción de Telegram'
    let artist = `@${cleanBot}`
    let base64Cover = ''

    const doc = targetMediaMsg.media.document
    if (doc) {
      if (doc.attributes) {
        for (const attr of doc.attributes) {
          if (attr instanceof Api.DocumentAttributeAudio) {
            if (attr.title) title = attr.title
            if (attr.performer) artist = attr.performer
          } else if (attr instanceof Api.DocumentAttributeFilename) {
            if (!title || title === 'Canción de Telegram') {
              title = attr.fileName.replace(/\.mp3$/i, '')
            }
          }
        }
      }

      if (doc.thumbs && doc.thumbs.length > 0) {
        try {
          const thumbBuffer = await activeClient.downloadMedia(doc.thumbs[0])
          if (thumbBuffer) {
            base64Cover = thumbBuffer.toString('base64')
          }
        } catch (thumbErr) {
          console.warn('Thumbnail download warning:', thumbErr.message)
        }
      }
    }

    console.log(` Streaming raw binary MP3 "${title}" (${artist}) to client...`)
    
    // Download binary audio buffer using 8 parallel workers
    const buffer = await activeClient.downloadMedia(targetMediaMsg.media, {
      workers: 8,
      chunkSize: 1024 * 1024,
    })

    // Auto-clean bot chat history in background so user's Telegram chat stays 100% clean!
    autoCleanBotHistory(activeClient, cleanBot)

    // Set Binary HTTP Response Headers
    res.setHeader('Content-Type', 'audio/mpeg')
    res.setHeader('Content-Length', buffer.length)
    res.setHeader('X-Song-Title', encodeURIComponent(title))
    res.setHeader('X-Song-Artist', encodeURIComponent(artist))
    if (base64Cover) {
      res.setHeader('X-Cover-Base64', base64Cover)
    }

    // Send raw binary MP3 stream directly!
    res.send(buffer)
  } catch (err) {
    console.error('Select Track Error:', err)
    res.status(500).json({ error: err.message || 'Error al descargar la opción seleccionada del bot.' })
  }
})

// POST Logout
app.post('/api/telegram/logout', async (req, res) => {
  try {
    if (client) {
      await client.disconnect()
      client = null
    }
    saveSavedConfig({ session: '', apiId: 0, apiHash: '' })
    res.json({ success: true })
  } catch (e) {
    res.status(500).json({ error: e.message })
  }
})

app.listen(PORT, HOST, () => {
  console.log(`🚀 Telegram MTProto Bot Engine Server running on http://${HOST}:${PORT}`)
})
