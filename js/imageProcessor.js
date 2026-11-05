/**
 * Image Processing Utilities
 */

/* global Image, document, createImageBitmap, Blob, URL, setTimeout, clearTimeout */

import { blobToBase64 as libBlobToBase64, base64ToBlob as libBase64ToBlob } from '../lib/snapspot-image/converter.js'

export class ImageProcessor {
  /**
   * Converts an image Blob directly to a Base64 Data URL.
   * Useful for images that don't need resizing or specific processing.
   * Now uses shared library function.
   * @param {Blob} imageBlob - The image Blob to convert.
   * @returns {Promise<string>} A promise that resolves with the Base64 Data URL.
   */
  async blobToBase64 (imageBlob) {
    return libBlobToBase64(imageBlob)
  }

  /**
   * Converts a Base64 Data URL string to a Blob object.
   * Now uses shared library function.
   * @param {string} base64String The Base64 Data URL (e.g., "data:image/png;base64,...").
   * @param {string} [mimeType] Optional MIME type. If not provided, it's extracted from the Base64 string.
   * @returns {Blob} The Blob object.
   */
  static base64ToBlob (base64String, mimeType = null) {
    return libBase64ToBlob(base64String, mimeType)
  }

  /**
   * Resizes and compresses an image file.
   *
   * Mobile photo pickers (iOS Photo Library, Android gallery) hand over very
   * large files (40+ megapixel HEIC/JPEG). The old implementation read the file
   * into a Base64 data URL and then decoded it through a full-size <img>, which
   * creates a memory spike of several hundred megabytes. iOS Safari - especially
   * an installed (standalone) PWA - reacts by killing the web process, so the
   * app looks "frozen" after picking a photo and nothing is saved.
   *
   * This version:
   *  - decodes straight from the File with createImageBitmap() and asks the
   *    decoder for an already downscaled bitmap (low peak memory),
   *  - only falls back to <img> + object URL (never a data URL) when needed,
   *  - always settles within a bounded time, so the loading overlay can never
   *    get stuck when a decode/toBlob callback is dropped by the browser.
   *
   * @param {File} imageFile - The original image file from user input.
   * @param {Object} options - Resizing and compression options.
   * @param {number} [options.maxWidth=1920] - Maximum width for the resized image.
   * @param {number} [options.maxHeight=1920] - Maximum height for the resized image.
   * @param {number} [options.quality=0.8] - JPEG/WebP compression quality (0 to 1).
   * @param {string} [options.outputFormat='image/jpeg'] - Output MIME type for the image.
   * @param {number} [options.timeoutMs=60000] - Safety timeout for the whole operation.
   * @returns {Promise<Blob>} A promise that resolves with the resized and compressed image as a Blob.
   */
  async processImage (imageFile, options = {}) {
    const settings = {
      maxWidth: options.maxWidth || 1920,
      maxHeight: options.maxHeight || 1920,
      quality: options.quality === undefined ? 0.8 : options.quality, // 80% quality for JPEG
      outputFormat: options.outputFormat || 'image/jpeg',
      timeoutMs: options.timeoutMs || 60000
    }

    let source = null
    try {
      source = await this._decodeImageFile(imageFile, settings)

      if (!source || !(source.width > 0) || !(source.height > 0)) {
        throw new Error('The photo could not be read (empty or invalid image).')
      }

      // Scale down to fit within maxWidth/maxHeight while keeping the aspect ratio
      const scale = Math.min(
        1,
        settings.maxWidth / source.width,
        settings.maxHeight / source.height
      )
      const width = Math.max(1, Math.round(source.width * scale))
      const height = Math.max(1, Math.round(source.height * scale))

      const canvas = document.createElement('canvas')
      canvas.width = width
      canvas.height = height
      const ctx = canvas.getContext('2d')
      if (!ctx) {
        throw new Error('The photo could not be processed on this device (no canvas support).')
      }

      // Flatten transparency to white so PNGs do not turn black when encoded as JPEG
      ctx.fillStyle = '#ffffff'
      ctx.fillRect(0, 0, width, height)
      source.draw(ctx, width, height)

      return await this._canvasToBlob(canvas, settings.outputFormat, settings.quality, settings.timeoutMs)
    } finally {
      if (source && typeof source.close === 'function') {
        source.close()
      }
    }
  }

  /**
   * Decoder abstraction: returns the decoded dimensions plus a draw/close pair.
   * @private
   */
  async _decodeImageFile (imageFile, { maxWidth, maxHeight, timeoutMs }) {
    const targetSize = Math.max(maxWidth, maxHeight)

    if (typeof createImageBitmap === 'function') {
      try {
        // resizeWidth keeps peak memory low for 40+ MP camera images.
        // Browsers that ignore the option simply return a full-size bitmap,
        // which we then scale down while drawing.
        const bitmap = await this._withTimeout(
          createImageBitmap(imageFile, { resizeWidth: targetSize, resizeQuality: 'high' }),
          timeoutMs,
          'reading the photo'
        )
        return {
          width: bitmap.width,
          height: bitmap.height,
          draw: (ctx, width, height) => ctx.drawImage(bitmap, 0, 0, width, height),
          close: () => {
            if (typeof bitmap.close === 'function') bitmap.close()
          }
        }
      } catch (bitmapError) {
        console.warn('ImageProcessor: createImageBitmap failed, trying <img> fallback:', bitmapError)
      }
    }

    return this._decodeImageFileWithImageElement(imageFile, timeoutMs)
  }

  /**
   * Fallback decoder using an <img> element and an object URL (no data URL,
   * which would double the memory usage for large photos).
   * @private
   */
  async _decodeImageFileWithImageElement (imageFile, timeoutMs) {
    const url = URL.createObjectURL(imageFile)
    const img = new Image()
    img.decoding = 'async'

    try {
      await this._withTimeout(
        new Promise((resolve, reject) => {
          img.onload = () => resolve()
          // Safari does not always provide a message here, so build our own
          img.onerror = () => reject(this._buildDecodeError(imageFile))
          img.src = url
        }),
        timeoutMs,
        'reading the photo'
      )

      // Make sure the pixels are ready before drawing (avoids blank canvases on iOS)
      if (typeof img.decode === 'function') {
        try {
          await img.decode()
        } catch (decodeError) {
          // onload already fired, so continue with what we have
        }
      }

      return {
        width: img.naturalWidth || img.width,
        height: img.naturalHeight || img.height,
        draw: (ctx, width, height) => ctx.drawImage(img, 0, 0, width, height),
        close: () => URL.revokeObjectURL(url)
      }
    } catch (error) {
      URL.revokeObjectURL(url)
      throw error
    }
  }

  /**
   * Build a helpful error for photos the browser cannot decode.
   * @private
   */
  _buildDecodeError (imageFile) {
    const name = (imageFile && imageFile.name) || ''
    const type = (imageFile && imageFile.type) || ''
    const isHeic = /heic|heif/i.test(type) || /\.(heic|heif)$/i.test(name)

    if (isHeic) {
      return new Error(
        'This photo is in HEIC/HEIF format, which this browser cannot read. ' +
        'On iPhone: Settings → Camera → Formats → "Most Compatible", or pick the photo via Files instead of the photo library.'
      )
    }

    return new Error('The photo could not be read. It may be damaged or in an unsupported format.')
  }

  /**
   * Reject a promise that never settles (dropped FileReader/canvas callbacks
   * happen on iOS when memory runs out) instead of hanging forever.
   * @private
   */
  _withTimeout (promise, ms, stage) {
    return new Promise((resolve, reject) => {
      let settled = false
      let timer = null

      const settle = (fn, value) => {
        if (settled) return
        settled = true
        if (timer) clearTimeout(timer)
        fn(value)
      }

      timer = setTimeout(() => {
        settle(reject, new Error(
          `Timed out while ${stage} (${Math.round(ms / 1000)}s). ` +
          'The image may be too large for this device - try a smaller photo or a JPEG instead of HEIC.'
        ))
      }, ms)

      promise.then(
        (value) => settle(resolve, value),
        (error) => settle(reject, error)
      )
    })
  }

  /**
   * Encode a canvas to a Blob, with a timeout and a toDataURL fallback because
   * Safari can drop the toBlob callback under memory pressure.
   * @private
   */
  async _canvasToBlob (canvas, outputFormat, quality, timeoutMs) {
    const blob = await new Promise((resolve) => {
      let settled = false
      let timer = null

      const finish = (value) => {
        if (settled) return
        settled = true
        if (timer) clearTimeout(timer)
        resolve(value)
      }

      timer = setTimeout(() => finish(null), Math.min(timeoutMs, 20000))

      try {
        canvas.toBlob((result) => finish(result), outputFormat, quality)
      } catch (error) {
        console.warn('ImageProcessor: canvas.toBlob threw, falling back to toDataURL:', error)
        finish(null)
      }
    })

    if (blob) {
      return blob
    }

    // Fallback: synchronous encoding (slower, but works where toBlob does not)
    const dataUrl = canvas.toDataURL(outputFormat, quality)
    if (!dataUrl || dataUrl.indexOf('data:') !== 0) {
      throw new Error('The photo could not be compressed on this device. Try adding a smaller photo.')
    }
    return libBase64ToBlob(dataUrl, outputFormat)
  }

  /**
   * Generates a small thumbnail Data URL from an image Blob for display in lists.
   * This method uses createImageBitmap for efficient scaling on the main thread
   * and minimizes memory overhead compared to full Image element loading.
   * For SVG files, it uses an Image element to preserve vector quality.
   * @param {Blob} imageBlob - The original image Blob from storage.
   * @param {number} maxSize - The maximum dimension (width or height) for the thumbnail.
   * @param {string} outputFormat - The output MIME type (e.g., 'image/jpeg', 'image/webp').
   * @param {number} quality - JPEG/WebP quality from 0 to 1.
   * @returns {Promise<string>} - A Promise that resolves with the Data URL of the thumbnail.
   */
  async generateThumbnailDataUrl (imageBlob, maxSize = 100, outputFormat = 'image/jpeg', quality = 0.7) {
    if (!(imageBlob instanceof Blob)) {
      console.error('DEBUG(imageProcessor): Invalid input for generateThumbnailDataUrl - not a Blob.', imageBlob)
      throw new Error('generateThumbnailDataUrl: Invalid input, imageBlob must be a Blob.')
    }

    // Special handling for SVG files
    if (imageBlob.type === 'image/svg+xml') {
      return new Promise((resolve, reject) => {
        const img = new Image()
        const url = URL.createObjectURL(imageBlob)

        img.onload = () => {
          try {
            const canvas = document.createElement('canvas')
            const ctx = canvas.getContext('2d')

            let width = img.naturalWidth || img.width
            let height = img.naturalHeight || img.height

            // Calculate new dimensions to fit within maxSize while maintaining aspect ratio
            if (width > height) {
              if (width > maxSize) {
                height = (height * maxSize) / width
                width = maxSize
              }
            } else {
              if (height > maxSize) {
                width = (width * maxSize) / height
                height = maxSize
              }
            }

            canvas.width = width
            canvas.height = height

            console.log(`DEBUG(imageProcessor): Drawing SVG to canvas for thumbnail. Canvas dimensions: ${canvas.width}x${canvas.height}`)
            ctx.drawImage(img, 0, 0, width, height)

            const dataUrl = canvas.toDataURL(outputFormat, quality)
            console.log(`DEBUG(imageProcessor): SVG thumbnail Data URL generated. Length: ${dataUrl.length}`)

            URL.revokeObjectURL(url)
            resolve(dataUrl)
          } catch (error) {
            console.error('DEBUG(imageProcessor): Error generating SVG thumbnail:', error)
            URL.revokeObjectURL(url)
            reject(error)
          }
        }

        img.onerror = (error) => {
          console.error('DEBUG(imageProcessor): Error loading SVG for thumbnail:', error)
          URL.revokeObjectURL(url)
          reject(new Error('Failed to load SVG image for thumbnail'))
        }

        img.src = url
      })
    }

    // Standard handling for raster images
    try {
      console.log('DEBUG(imageProcessor): Calling createImageBitmap with Blob:', imageBlob)
      const bitmap = await createImageBitmap(imageBlob)
      console.log('DEBUG(imageProcessor): createImageBitmap successful. Bitmap dimensions:', bitmap.width, 'x', bitmap.height)

      const canvas = document.createElement('canvas')
      const ctx = canvas.getContext('2d')

      let { width, height } = bitmap

      // Calculate new dimensions to fit within maxSize while maintaining aspect ratio
      if (width > height) {
        if (width > maxSize) {
          height = (height * maxSize) / width
          width = maxSize
        }
      } else {
        if (height > maxSize) {
          width = (width * maxSize) / height
          height = maxSize
        }
      }

      canvas.width = width
      canvas.height = height

      console.log(`DEBUG(imageProcessor): Drawing bitmap to canvas. Canvas dimensions: ${canvas.width}x${canvas.height}`)
      ctx.drawImage(bitmap, 0, 0, width, height)

      // --- FIX STARTS HERE ---
      console.log(`DEBUG(imageProcessor): Synchronously converting canvas to Data URL. Format: ${outputFormat}, Quality: ${quality}`)
      const dataUrl = canvas.toDataURL(outputFormat, quality) // Directly assigned
      console.log(`DEBUG(imageProcessor): Data URL generated. Length: ${dataUrl.length}`)
      return dataUrl // Directly returned
      // --- FIX ENDS HERE ---
    } catch (error) {
      console.error('DEBUG(imageProcessor): Error generating thumbnail Data URL IN CATCH BLOCK:', error)
      return null
    }
  }

  /**
   * Prepares an array of raw map objects for UI display.
   * Generates thumbnails using cache and settings.
   * @param {Array&lt;Object&gt;} rawMaps - Raw maps from storage.
   * @param {Map} thumbnailCache - App thumbnail cache.
   * @param {Object} imageCompressionSettings - App image compression settings.
   * @returns {Promise&lt;Array&lt;Object&gt;&gt;} Prepared maps with thumbnailDataUrl.
   */
  async prepareMapsForDisplay (rawMaps, thumbnailCache, imageCompressionSettings) {
    return Promise.all(rawMaps.map(async (map) => {
      let thumbnailDataUrl = thumbnailCache.get(map.id)
      // If no thumbnail in cache and map data is a Blob (from storage)
      if (!thumbnailDataUrl && map.imageData instanceof Blob) {
        try {
          // Use settings for thumbnails
          const mapThumbnailSettings = imageCompressionSettings.thumbnail
          thumbnailDataUrl = await this.generateThumbnailDataUrl(
            map.imageData,
            mapThumbnailSettings.maxSize,
            'image/jpeg',
            mapThumbnailSettings.quality || 0.7
          )
          if (thumbnailDataUrl) {
            thumbnailCache.set(map.id, thumbnailDataUrl)
          }
        } catch (thumbError) {
          console.warn(`App: Failed to generate thumbnail for map ${map.id}:`, thumbError)
          thumbnailDataUrl = null
        }
      } else if (!map.imageData || !(map.imageData instanceof Blob)) {
        // If map.imageData is null/undefined or not a Blob, explicitly set thumbnail to null
        thumbnailDataUrl = null
      }
      // Return map object with the generated/cached thumbnailDataUrl
      return { ...map, thumbnailDataUrl }
    }))
  }
}
