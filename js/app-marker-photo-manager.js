/**
 * SnapSpot PWA - Marker and Photo Management System
 * Handles marker creation, management, and photo operations
 */

/* global requestAnimationFrame */

import * as MapInteractions from './app-map-interactions.js'
import { createPhotoGalleryModal } from './ui/photo-gallery-modal.js'
import { onShowPhotoOnMap } from './app-search.js'

// Export all marker and photo management functions
export async function placeMarker (app, options = {}) {
  if (!app.currentMap || !app.mapRenderer.imageData) {
    console.warn('Cannot place marker: No map loaded or image data unavailable.')
    app.showNotification('Please load a map first before placing a marker.', 'warning')
    return
  }

  app.showLoading('Placing marker...')

  try {
    const centerX = app.mapRenderer.canvas.width / 2
    const centerY = app.mapRenderer.canvas.height / 2

    // Convert canvas center coordinates to map (image) coordinates
    const mapCoords = app.mapRenderer.screenToMap(centerX, centerY)

    if (!mapCoords) {
      throw new Error('Failed to convert screen coordinates to map coordinates.')
    }

    const markerTypeId = options.markerTypeId || app.defaultMarkerTypeId || null

    const newMarker = {
      mapId: app.currentMap.id,
      x: mapCoords.x,
      y: mapCoords.y,
      description: `Marker at ${mapCoords.x.toFixed(0)}, ${mapCoords.y.toFixed(0)}` // Default description
    }

    // Attach marker type ID if specified (Phase 4: Custom Marker Types)
    if (markerTypeId) {
      newMarker.markerTypeId = markerTypeId

      // If the type supports direction (point behavior + arrow shape), initialize to 0
      try {
        const typeDef = await app.storage.getMarkerTypeDefinition(markerTypeId)
        if (typeDef && typeDef.behavior === 'point' && typeDef.shape === 'arrow') {
          newMarker.direction = 0
        }
      } catch (typeError) {
        console.warn('Could not check marker type for direction support:', typeError)
      }
    }

    const savedMarker = await app.storage.addMarker(newMarker)
    app.markers.push(savedMarker) // Add to local array
    app.mapRenderer.setMarkers(app.markers) // Update mapRenderer
    app.mapRenderer.render() // Re-render to show the new marker

    app.showNotification('Marker placed successfully!', 'success')
    app.updateAppStatus('Marker added')
    console.log('Placed new marker:', savedMarker)
  } catch (error) {
    console.error('Failed to place marker:', error)
    app.showErrorMessage('Error Placing Marker', error.message)
  } finally {
    app.hideLoading()
  }
}

export async function placeLinePair (app) {
  // Line markers use `behavior: 'line-pair'` for connector rendering dispatch.
  // The `type: 'line'` field is maintained for backward compatibility with
  // legacy code paths (e.g., line-marker-details-modal.js, renderLineConnectors()).
  // Line connectors and editing are independent of the visual type definition system.
  if (!app.currentMap || !app.mapRenderer.imageData) {
    console.warn('Cannot place line: No map loaded or image data unavailable.')
    app.showNotification('Please load a map first before placing a line.', 'warning')
    return
  }

  app.showLoading('Placing line...')

  try {
    const centerX = app.mapRenderer.canvas.width / 2
    const centerY = app.mapRenderer.canvas.height / 2
    const offset = app.mapRenderer.canvas.width * 0.15
    const lineGroupId = crypto.randomUUID()

    const startMapCoords = app.mapRenderer.screenToMap(centerX - offset, centerY)
    const endMapCoords = app.mapRenderer.screenToMap(centerX + offset, centerY)

    if (!startMapCoords || !endMapCoords) {
      throw new Error('Failed to convert screen coordinates to map coordinates.')
    }

    const baseLineMarker = {
      mapId: app.currentMap.id,
      type: 'line',
      markerTypeId: 'builtin-line-marker',
      lineGroupId,
      lineColor: '#e53e3e',
      lineCaption: '',
      description: 'Line boundary'
    }

    const firstLineMarker = await app.storage.addMarker({
      ...baseLineMarker,
      x: startMapCoords.x,
      y: startMapCoords.y
    })

    const secondLineMarker = await app.storage.addMarker({
      ...baseLineMarker,
      x: endMapCoords.x,
      y: endMapCoords.y
    })

    app.markers.push(firstLineMarker, secondLineMarker)

    app.markersLocked = false
    window.localStorage.setItem('markersLocked', 'false')
    app.updateMarkerLockButtonUI()
    app.mapRenderer.setMarkersEditable(true)
    app.mapRenderer.setMarkers(app.markers)
    app.mapRenderer.render()

    app.showNotification('Line placed – drag the endpoints to position it.', 'success')
    app.updateAppStatus('Line added')
  } catch (error) {
    console.error('Failed to place line:', error)
    app.showErrorMessage('Error Placing Line', error.message)
  } finally {
    app.hideLoading()
  }
}

export function getMarkerAtPoint (app, clientX, clientY) {
  return MapInteractions.getMarkerAtPoint(app, clientX, clientY)
}

export async function showMarkerDetails (app, markerId) {
  app.showLoading('Loading marker details...')
  try {
    const marker = await app.storage.getMarker(markerId)
    if (!marker) {
      throw new Error('Marker not found.')
    }

    if (marker.type === 'line') {
      app.modalManager.createLineMarkerDetailsModal(
        marker,
        {
          onSave: async (markerIdToSave, updates) => {
            app.showLoading('Saving line details...')
            try {
              const sourceMarker = app.markers.find(m => m.id === markerIdToSave) || marker
              const pairMarkers = app.markers.filter(m => m.lineGroupId === sourceMarker.lineGroupId)
              if (pairMarkers.length === 0) {
                pairMarkers.push(sourceMarker)
              }

              await Promise.all(pairMarkers.map(async pairMarker => {
                await app.storage.updateMarker(pairMarker.id, {
                  description: updates.description,
                  lineColor: updates.lineColor,
                  lineCaption: updates.lineCaption
                })
                pairMarker.description = updates.description
                pairMarker.lineColor = updates.lineColor
                pairMarker.lineCaption = updates.lineCaption
              }))

              app.mapRenderer.setMarkers(app.markers)
              app.mapRenderer.render()
              app.showNotification('Line details updated.', 'success')
              return true
            } catch (error) {
              console.error('Failed to save line details:', error)
              app.showErrorMessage('Save Error', `Failed to save line details: ${error.message}`)
              return false
            } finally {
              app.hideLoading()
            }
          },
          onDeletePair: async (markerIdToDelete) => {
            app.modalManager.closeTopModal()
            await deleteMarker(app, markerIdToDelete)
          },
          onClose: () => {
            app.updateAppStatus('Ready')
          }
        }
      )
      app.updateAppStatus(`Viewing line marker: ${marker.id}`)
      return
    }

    const allPhotosForMarker = await app.storage.getPhotosForMarker(marker.id)
    const validPhotos = allPhotosForMarker.filter(photo => (marker.photoIds || []).includes(photo.id))

    const displayX = marker.x.toFixed(0)
    const displayY = marker.y.toFixed(0)

    // Phase 4: Look up marker type definition and direction
    let markerTypeDef = null
    const markerTypeId = marker.markerTypeId || null
    if (markerTypeId) {
      try {
        markerTypeDef = await app.storage.getMarkerTypeDefinition(markerTypeId)
      } catch (e) {
        console.warn('Could not load marker type definition:', e)
      }
    }
    const direction = marker.direction !== undefined ? marker.direction : null
    const hasDirection = markerTypeDef && markerTypeDef.behavior === 'point' && markerTypeDef.shape === 'arrow'

    // Fetch all marker type definitions for type-change dropdown
    let allTypeDefs = []
    try {
      allTypeDefs = await app.storage.getAllMarkerTypeDefinitions()
    } catch (e) {
      console.warn('Could not load marker type definitions:', e)
    }

    app.modalManager.createMarkerDetailsModal(
      {
        id: marker.id,
        mapId: marker.mapId,
        description: marker.description,
        coords: `X: ${displayX}, Y: ${displayY}`,
        photoCount: validPhotos.length,
        photos: validPhotos, // Pass photo data to the modal
        markerTypeId,
        direction,
        hasDirection,
        markerTypeDef,
        allTypeDefs, // All type definitions for type-change dropdown
        mapRotation: app.mapRenderer?.currentMapRotation || 0
      },
      // Callbacks for modal actions
      // onAddPhotos callback
      async () => {
        console.log('Add photos button clicked for marker', marker.id)
        if (app.modalManager.getTopModalId() === 'marker-details-modal') {
          app.modalManager.closeTopModal()
        }
        await new Promise(resolve => setTimeout(resolve, 350)) // Wait for modal to fully close

        const photosWereAdded = await addPhotosToMarker(app, marker.id)
        console.log('App: onAddPhotos photosWereAdded:', photosWereAdded)

        if (photosWereAdded && app.autoCloseMarkerDetails) {
          app.showNotification('Marker details modal automatically closed after adding photos.', 'info')
        } else {
          await showMarkerDetails(app, marker.id)
        }
      },
      // onEditMarker callback (REVISED: This now directly triggers edit mode in modal)
      async (markerIdToEdit) => {
        console.log(`Edit marker button clicked for ${markerIdToEdit}. Toggling edit mode.`)
        // No need to close/re-open modal here, edit happens in-place
      },
      // onSaveDescription callback (NEW)
      async (markerIdToSave, newDescription, extraUpdates = {}) => {
        app.showLoading('Saving...')
        try {
          const updates = {
            description: newDescription,
            lastModified: new Date(),
            ...extraUpdates
          }
          await app.storage.updateMarker(markerIdToSave, updates)
          const localMarker = app.markers.find(m => m.id === markerIdToSave)
          if (localMarker) {
            localMarker.description = newDescription
            if (extraUpdates.direction !== undefined) {
              localMarker.direction = extraUpdates.direction
            }
            if (extraUpdates.markerTypeId !== undefined) {
              localMarker.markerTypeId = extraUpdates.markerTypeId
              // If changing to arrow type, ensure direction is set
              if (extraUpdates.direction !== undefined) {
                localMarker.direction = extraUpdates.direction
              }
            }
          }
          app.modalManager.updateMarkerDetailsDescription(markerIdToSave, newDescription)
          app.showNotification('Changes saved.', 'success')
          console.log(`Marker ${markerIdToSave} saved with updates:`, updates)
          await app.refreshMarkersDisplay() // Re-render map to reflect changes
        } catch (error) {
          console.error('Failed to save:', error)
          app.showErrorMessage('Save Error', `Failed to save: ${error.message}`)
        } finally {
          app.hideLoading()
        }
      },
      // onDeleteMarker callback
      async (markerIdToDelete) => {
        console.log(`Delete marker ${markerIdToDelete} clicked`)
        app.modalManager.closeTopModal()
        await deleteMarker(app, markerIdToDelete)
      },
      // onDeletePhoto callback
      async (markerIdFromModal, photoIdFromModal) => { // <--- These arguments are provided by the modal
        app.modalManager.closeTopModal()
        await deletePhotoFromMarker(app, markerIdFromModal, photoIdFromModal)
        await showMarkerDetails(app, markerIdFromModal) // Correctly calling itself by original name
      },
      // onViewPhoto callback - This now opens the photo gallery in single photo mode
      async (photoIdFromModal) => { // <--- This argument is provided by the modal
        // Get all photos for the current marker
        const markerPhotos = await app.storage.getPhotosForMarker(markerId)

        // Get all markers for the current map to enrich photo data with marker descriptions
        const allMarkersForMap = await app.storage.getMarkersForMap(app.currentMap.id)
        const markerMap = new Map(allMarkersForMap.map(marker => [marker.id, marker]))

        // Enrich photos with associated marker descriptions and ensure thumbnailDataUrl is a valid URL or Data URL
        const enrichedPhotos = await Promise.all(markerPhotos.map(async photo => {
          const associatedMarker = markerMap.get(photo.markerId)

          let thumbnailDataUrl = photo.thumbnailDataUrl
          // If thumbnailDataUrl is not set but thumbnailData exists, convert it
          if (!thumbnailDataUrl && photo.thumbnailData) {
            if (photo.thumbnailData instanceof Blob) {
              thumbnailDataUrl = URL.createObjectURL(photo.thumbnailData)
              // Track for cleanup with the gallery modal
              if (app && app.modalManager && typeof app.modalManager.trackObjectUrl === 'function') {
                app.modalManager.trackObjectUrl('photo-gallery-modal', thumbnailDataUrl)
              }
            } else {
              thumbnailDataUrl = photo.thumbnailData // Assume it's a Data URL
            }
          } else if (!thumbnailDataUrl && !photo.thumbnailData && photo.imageData) {
            try {
              thumbnailDataUrl = await app.imageProcessor.generateThumbnailDataUrl(
                photo.imageData,
                app.imageCompressionSettings.thumbnail.maxSize
              )
            } catch (error) {
              console.warn(`Failed to generate thumbnail for photo ${photo.id}:`, error)
            }
          }

          return {
            ...photo,
            mapId: app.currentMap ? app.currentMap.id : null,
            thumbnailDataUrl: thumbnailDataUrl || null,
            markerDescription: associatedMarker ? associatedMarker.description : 'No marker description'
          }
        }))

        // Close the marker details modal
        app.modalManager.closeTopModal()

        // Show the photo gallery modal starting with the specific photo in single view
        createPhotoGalleryModal(
          app.modalManager,
          enrichedPhotos,
          {
            title: `Marker Gallery: ${marker.description || 'Untitled Marker'}`,
            showOnMapOption: false,
            initialPhotoId: photoIdFromModal
          },
          null, // onShowOnMap
          // onDeletePhoto callback for the gallery
          async (photoIdToDelete) => {
            // Delete the photo from storage
            await app.storage.deletePhoto(photoIdToDelete)
            console.log(`Photo ${photoIdToDelete} deleted from storage.`)

            // Update the UI to reflect the deletion
            if (app.currentMap) {
              // Update local markers array if needed
              const localMarker = app.markers.find(m => m.id === marker.id)
              if (localMarker) {
                localMarker.photoIds = localMarker.photoIds.filter(id => id !== photoIdToDelete)
                localMarker.hasPhotos = (localMarker.photoIds.length > 0)
                app.mapRenderer.setMarkers(app.markers)
                app.mapRenderer.render()
              }
            }

            app.showNotification('Photo deleted successfully.', 'success')

            // Close and reopen the gallery to refresh the display
            app.modalManager.closeTopModal()
            await new Promise(resolve => setTimeout(resolve, 350)) // Wait for modal to close
            await showMarkerDetails(app, marker.id) // Show parent marker details again
          },
          // onClose callback
          async () => {
            console.log('Marker photo gallery closed.')
            // Reopen marker details after gallery closes
            await showMarkerDetails(app, marker.id)
          },
          app.storage // Pass storage for metadata
        )
      },
      // onClose callback
      () => {
        console.log('Marker details modal closed.')
        app.updateAppStatus('Ready')
      },
      // storage instance for metadata
      app.storage
    )
    app.updateAppStatus(`Viewing marker: ${marker.id}`)
  } catch (error) {
    console.error('Failed to show marker details:', error)
    app.showErrorMessage('Marker Error', `Failed to open marker details: ${error.message}`) // This catches the "Marker not found" error, or others.
  } finally {
    app.hideLoading()
  }
}

export async function deleteMarker (app, markerId) {
  app.showLoading('Deleting marker...')
  try {
    const markerToDelete = app.markers.find(m => m.id === markerId) || await app.storage.getMarker(markerId)

    const markerIdsToDelete = [markerId]
    if (markerToDelete && markerToDelete.type === 'line' && markerToDelete.lineGroupId) {
      const partnerMarker = app.markers.find(m => m.id !== markerId && m.lineGroupId === markerToDelete.lineGroupId)
      if (partnerMarker) {
        markerIdsToDelete.push(partnerMarker.id)
      }
    }

    for (const idToDelete of markerIdsToDelete) {
      await app.storage.deleteMarker(idToDelete)
      console.log(`Marker ${idToDelete} and its photos deleted from storage.`)
    }

    app.markers = app.markers.filter(m => !markerIdsToDelete.includes(m.id))
    app.mapRenderer.setMarkers(app.markers)
    app.mapRenderer.render() // Re-render map to remove the marker visually

    app.showNotification(markerIdsToDelete.length > 1 ? 'Line pair deleted successfully.' : 'Marker deleted successfully.', 'success')
    app.updateAppStatus('Marker deleted.')

    // If the currently viewed map has no markers left, update status or provide a hint
    if (app.currentMap && app.markers.length === 0) {
      app.updateAppStatus('No markers on this map.')
    }
  } catch (error) {
    console.error('Failed to delete marker:', error)
    app.showErrorMessage('Delete Marker Error', `Failed to delete marker: ${error.message}`)
  } finally {
    app.hideLoading()
  }
}

export async function addPhotosToMarker (app, markerId) {
  app.showLoading('Adding photos...')
  let photosAdded = false
  try {
    const selectedFiles = await app.fileManager.selectFiles(true, true)
    if (!selectedFiles || selectedFiles.length === 0) {
      app.showNotification('Photo selection cancelled.', 'info')
      return false // Indicate no photos were added
    }

    const photoIdsToAdd = []
    const failedFiles = []
    // Fetch only filenames of photos on the active map (optimized for duplicate checking)
    // MODIFIED: Use this.currentMap.id and optimized method for faster duplicate detection
    const existingFileNames = await app.storage.getPhotoFileNamesForMap(app.currentMap.id)

    for (const file of selectedFiles) {
      const displayName = file.name || 'photo'
      app.updateAppStatus(`Processing photo: ${displayName}...`)

      // Process each file in isolation: one unreadable photo (e.g. HEIC on
      // Android, or an image that is too large for the device) must not abort
      // the whole batch or leave the loading overlay behind.
      try {
        const isDuplicateAllowedSetting = app.allowDuplicatePhotos

        if (!isDuplicateAllowedSetting) { // Only do check IF setting says NO duplicates
          const isDuplicateFound = existingFileNames.has(file.name)
          // If a duplicate is found ANYWHERE on the map, skip this file
          if (isDuplicateFound) {
            app.showNotification(`Skipping duplicate photo: ${displayName} (already exists on this map)`, 'warning')
            continue // Skip this file
          }
        }
        const processOptions = {
          maxWidth: app.imageCompressionSettings.photo.maxWidth,
          maxHeight: app.imageCompressionSettings.photo.maxHeight,
          quality: app.imageCompressionSettings.photo.quality,
          outputFormat: 'image/jpeg',
          timeoutMs: 60000
        }
        const processedImageBlob = await app.imageProcessor.processImage(file, processOptions)
        let thumbnailDataUrl = null
        try {
          thumbnailDataUrl = await app.imageProcessor.generateThumbnailDataUrl(processedImageBlob, app.imageCompressionSettings.thumbnail.maxSize, 'image/jpeg', app.imageCompressionSettings.thumbnail.quality)
        } catch (thumbError) {
          // A missing thumbnail must not block saving the photo itself
          console.warn(`Failed to generate thumbnail for ${displayName}:`, thumbError)
        }
        const photoData = {
          markerId,
          imageData: processedImageBlob,
          thumbnailData: thumbnailDataUrl,
          fileName: file.name,
          fileType: 'image/jpeg',
          fileSize: processedImageBlob.size
        }
        const savedPhoto = await app.storage.addPhoto(photoData)
        photoIdsToAdd.push(savedPhoto.id)
      } catch (fileError) {
        console.error(`Failed to add photo "${displayName}":`, fileError)
        failedFiles.push({ name: displayName, message: fileError.message || String(fileError) })
      }
    }

    if (failedFiles.length > 0) {
      console.warn('Photos that could not be added:', failedFiles)
      const reason = failedFiles[0].message
      app.showErrorMessage(
        'Photo Error',
        `${failedFiles.length} of ${selectedFiles.length} photo(s) could not be added.\n\n` +
        `"${failedFiles[0].name}": ${reason}`
      )
    }
    // Update the marker with the new photo IDs
    if (photoIdsToAdd.length > 0) {
      const marker = await app.storage.getMarker(markerId)
      if (marker) {
        // Ensure photoIds array is initialized and add new unique IDs
        const updatedPhotoIds = [...new Set([...(marker.photoIds || []), ...photoIdsToAdd])]
        await app.storage.updateMarker(markerId, { photoIds: updatedPhotoIds, lastModified: new Date() })
        app.showNotification(`${photoIdsToAdd.length} photo(s) added to marker.`, 'success')
        //  Update local markers array and re-render map for visual change
        const localMarker = app.markers.find(m => m.id === markerId)
        if (localMarker) {
          localMarker.photoIds = updatedPhotoIds // Update local photoIds
          localMarker.hasPhotos = (updatedPhotoIds.length > 0) // Update local hasPhotos status (will be true)
        }
        app.mapRenderer.setMarkers(app.markers) // Pass updated local array
        app.mapRenderer.render() // Re-render to reflect new color if needed
        photosAdded = true // <--- Set flag to true if photos were successfully added
      }
    }
  } catch (error) {
    console.error('Failed to add photos to marker:', error)
    app.showErrorMessage('Photo Error', `Failed to add photos: ${error.message}`)
  } finally {
    app.hideLoading()
  }
  return photosAdded // <--- Return the flag
}

export async function deletePhotoFromMarker (app, markerId, photoId) {
  console.log('app.js: deletePhotoFromMarker received markerId:', markerId, 'photoIdToDelete:', photoId) // <--- ADD THIS LOG
  app.showLoading('Removing photo...')
  try {
    // 1. Get the marker and remove the photoId from its photoIds array
    const marker = await app.storage.getMarker(markerId)
    if (marker) {
      const updatedPhotoIds = marker.photoIds.filter(id => id !== photoId)
      await app.storage.updateMarker(markerId, { photoIds: updatedPhotoIds, lastModified: new Date() })
      console.log(`Removed photoId ${photoId} from marker ${markerId}`)

      //  Update local markers array and re-render map for visual change
      const localMarker = app.markers.find(m => m.id === markerId)
      if (localMarker) {
        localMarker.photoIds = updatedPhotoIds // Update local photoIds
        localMarker.hasPhotos = (updatedPhotoIds.length > 0) // Update local hasPhotos status
      }
      app.mapRenderer.setMarkers(app.markers) // Pass updated local array
      app.mapRenderer.render() // Re-render to reflect new color if needed
    } else {
      console.warn(`Marker ${markerId} not found when trying to delete photo ${photoId} reference.`)
    }

    // 2. Delete the photo itself from the photos store
    await app.storage.deletePhoto(photoId)
    console.log(`Photo ${photoId} deleted from storage.`)

    app.showNotification('Photo removed successfully.', 'success')
    // Implicitly, the refresh of the marker details modal will show the update
  } catch (error) {
    console.error('Failed to delete photo from marker:', error)
    app.showErrorMessage('Delete Photo Error', `Failed to remove photo: ${error.message}`)
  } finally {
    app.hideLoading()
  }
}

export async function showMapPhotoGallery (app) {
  if (!app.currentMap) {
    app.showNotification('Please load a map first before viewing the gallery.', 'warning')
    return
  }

  app.showLoading('Loading photo gallery...')
  try {
    // Get all photos for the current map
    const allPhotosForMap = await app.storage.getPhotosForMap(app.currentMap.id)

    // Get all markers for the current map to enrich photo data with marker descriptions
    const allMarkersForMap = await app.storage.getMarkersForMap(app.currentMap.id)
    const markerMap = new Map(allMarkersForMap.map(marker => [marker.id, marker]))

    // Enrich photos with associated marker descriptions and ensure thumbnailDataUrl is a valid string (object URL or Data URL)
    const enrichedPhotos = await Promise.all(allPhotosForMap.map(async photo => {
      const associatedMarker = markerMap.get(photo.markerId)

      let thumbnailDataUrl = photo.thumbnailDataUrl

      if (!thumbnailDataUrl && photo.thumbnailData) {
        if (photo.thumbnailData instanceof Blob) {
          console.log('[Gallery Enrich] Photo', photo.id, 'thumbnailData is a Blob, creating object URL.')
          thumbnailDataUrl = URL.createObjectURL(photo.thumbnailData)
          // Track for cleanup with the gallery modal
          if (app && app.modalManager && typeof app.modalManager.trackObjectUrl === 'function') {
            app.modalManager.trackObjectUrl('photo-gallery-modal', thumbnailDataUrl)
          }
        } else if (typeof photo.thumbnailData === 'string') {
          console.log('[Gallery Enrich] Photo', photo.id, 'thumbnailData is a string (Data URL).')
          thumbnailDataUrl = photo.thumbnailData
        } else {
          // Robust: skip any object or unexpected type
          console.warn('[Gallery Enrich] Photo', photo.id, 'thumbnailData is unexpected type (not Blob or string), skipping thumbnail. Type:', typeof photo.thumbnailData, photo.thumbnailData)
          thumbnailDataUrl = null
        }
      } else if (!thumbnailDataUrl && !photo.thumbnailData && photo.imageData) {
        try {
          thumbnailDataUrl = await app.imageProcessor.generateThumbnailDataUrl(
            photo.imageData,
            app.imageCompressionSettings.thumbnail.maxSize
          )
          console.log('[Gallery Enrich] Photo', photo.id, 'generated thumbnailDataUrl from imageData.')
        } catch (error) {
          console.warn(`Failed to generate thumbnail for photo ${photo.id}:`, error)
        }
      }

      if (thumbnailDataUrl && typeof thumbnailDataUrl !== 'string') {
        console.error('[Gallery Enrich] Photo', photo.id, 'thumbnailDataUrl is not a string! Value:', thumbnailDataUrl)
        thumbnailDataUrl = null
      } else {
        console.log('[Gallery Enrich] Photo', photo.id, 'final thumbnailDataUrl:', thumbnailDataUrl)
      }

      return {
        ...photo,
        mapId: app.currentMap.id, // Add mapId for onShowPhotoOnMap function
        mapName: app.currentMap.name, // Add mapName for display
        thumbnailDataUrl: thumbnailDataUrl || null,
        markerDescription: associatedMarker ? associatedMarker.description : 'No marker description'
      }
    }))

    // Show the gallery modal
    createPhotoGalleryModal(
      app.modalManager,
      enrichedPhotos,
      {
        title: `Map Gallery: ${app.currentMap.name}`,
        showOnMapOption: true
      },
      // onShowOnMap callback
      async (photoData) => {
        // Close gallery modal
        app.modalManager.closeTopModal()

        await onShowPhotoOnMap(app, photoData)
      },
      // onDeletePhoto callback
      async (photoId) => {
        // Find the photo to get its markerId
        const photo = enrichedPhotos.find(p => p.id === photoId)
        if (!photo) {
          app.showNotification('Photo not found.', 'warning')
          return
        }

        // Delete the photo from storage
        await app.storage.deletePhoto(photoId)
        console.log(`Photo ${photoId} deleted from storage.`)

        // Update the UI to reflect the deletion
        if (app.currentMap) {
          // Update local markers array if needed
          const localMarker = app.markers.find(m => m.id === photo.markerId)
          if (localMarker) {
            localMarker.photoIds = localMarker.photoIds.filter(id => id !== photoId)
            localMarker.hasPhotos = (localMarker.photoIds.length > 0)
            app.mapRenderer.setMarkers(app.markers)
            app.mapRenderer.render()
          }
        }

        app.showNotification('Photo deleted successfully.', 'success')

        // Close and reopen the gallery to refresh the display
        app.modalManager.closeTopModal()
        await new Promise(resolve => setTimeout(resolve, 350)) // Wait for modal to close
        await showMapPhotoGallery(app)
      },
      // onClose callback
      () => {
        console.log('Map photo gallery closed.')
        app.updateAppStatus('Ready')
      },
      app.storage // Pass storage for metadata
    )
    app.updateAppStatus(`Viewing photo gallery for map: ${app.currentMap.name}`)
  } catch (error) {
    console.error('Failed to load photo gallery:', error)
    app.showErrorMessage('Gallery Error', `Failed to load photo gallery: ${error.message}`)
  } finally {
    app.hideLoading()
  }
}

export async function deletePhotoFromImageViewer (app, photoId, markerId) {
  console.log(`App: Deleting photo ${photoId} for marker ${markerId} from image viewer.`)
  app.showLoading('Deleting image...')
  try {
    // 1. Close the image viewer modal first
    app.modalManager.closeTopModal() // This also handles object URL cleanup

    // 2. Call the existing method to handle the actual deletion from storage and UI updates
    await deletePhotoFromMarker(app, markerId, photoId)

    // 3. CRITICAL FIX: Explicitly close any existing marker details modal *before* displaying updated one
    const existingMarkerDetailsModal = document.getElementById('marker-details-modal')
    if (existingMarkerDetailsModal) {
      // Use closeModal (which handles transitions) with the specific modal element
      await app.modalManager.closeModal(existingMarkerDetailsModal)
      console.log('App: Closed existing marker details modal before refreshing.')
    }

    // 4. After deletion and successful UI update, re-open the marker details modal with the latest data
    //    This ensures the photo list in the marker details modal is also updated.
    await showMarkerDetails(app, markerId) // This will create and display a new, updated modal.

    app.showNotification('Image deleted successfully.', 'success')
    app.updateAppStatus('Image deleted.')
  } catch (error) {
    console.error('App: Failed to delete photo from image viewer:', error)
    app.showErrorMessage('Delete Photo Error', `Failed to delete image: ${error.message}`)
  } finally {
    app.hideLoading()
  }
}

export async function handleViewImageInViewer (app, id, type) {
  console.log(`app.js: handleViewImageInViewer received ID: ${id}, type: ${type}`)
  app.showLoading('Loading image...')
  try {
    let item
    let imageBlob
    let title
    let onDeleteCallback = null
    let photoIdForViewer = null

    if (type === 'map') {
      item = await app.storage.getMap(id)
      if (!item || !item.imageData) {
        console.error('Map data or image data not found for ID:', id)
        app.showErrorMessage('Image Load Error', 'Map image data not found.')
        return
      }
      imageBlob = item.imageData
      title = item.name || item.fileName || 'Map Image'
      // No delete option for maps from image viewer
    } else if (type === 'photo') {
      item = await app.storage.getPhoto(id)
      if (!item || !item.imageData) { // Check for photo.markerId
        console.error('Photo data or image data not found for ID:', id)
        app.showErrorMessage('Image Load Error', 'Photo image data not found.')
        return
      }
      imageBlob = item.imageData
      title = item.fileName || 'Photo Image'
      photoIdForViewer = item.id // Pass photo ID for viewer deletion context

      // CORRECTED: Retrieve markerId directly from the fetched photo object
      const markerIdFromPhoto = item.markerId
      if (markerIdFromPhoto) {
        onDeleteCallback = async (idToDelete) => {
          await deletePhotoFromImageViewer(app, idToDelete, markerIdFromPhoto)
        }
      } else {
        console.warn(`Photo ID ${id} has no associated markerId. Cannot provide delete functionality.`)
      }
    } else {
      console.error('Unknown type for handleViewImageInViewer:', type)
      app.showErrorMessage('Image Load Error', 'Invalid image type specified.')
      return
    }

    // Create object URL and pass to modalManager
    const imageUrl = URL.createObjectURL(imageBlob)
    // Track this object URL for cleanup if needed in the future
    app.modalManager.trackObjectUrl('image-viewer-modal', imageUrl)
    app.modalManager.currentObjectUrl = imageUrl

    app.modalManager.createImageViewerModal(
      app.modalManager.currentObjectUrl,
      title,
      photoIdForViewer,
      onDeleteCallback,
      () => {
        // Clean up the object URL when the image viewer closes
        if (app.modalManager.currentObjectUrl) {
          URL.revokeObjectURL(app.modalManager.currentObjectUrl)
          app.modalManager.currentObjectUrl = null
        }
        app.updateAppStatus('Image viewer closed.')
      }
    )
    app.updateAppStatus(`Viewing image: ${title}`)
  } catch (error) {
    console.error('Error displaying image in viewer:', error)
    app.showErrorMessage('Image Load Error', `Failed to load image: ${error.message}`)
  } finally {
    app.hideLoading()
  }
}

// ========================================
// Phase 4: Custom Type Picker
// ========================================

const SHAPE_ICONS = {
  circle: '●',
  square: '■',
  diamond: '◆',
  arrow: '▲'
}

/**
 * Open a type picker popup for the "Place Custom" button.
 * Shows all non-default marker types + line pair option + create new.
 * @param {Object} app - SnapSpotApp instance
 */
export async function openCustomTypePicker (app) {
  if (!app.currentMap || !app.mapRenderer.imageData) {
    app.showNotification('Please load a map first before placing a marker.', 'warning')
    return
  }

  // Remove any existing picker
  const existingPicker = document.getElementById('custom-type-picker')
  if (existingPicker) {
    existingPicker.remove()
    return
  }

  // Fetch marker type definitions
  let allDefinitions = []
  try {
    allDefinitions = await app.storage.getAllMarkerTypeDefinitions()
  } catch (error) {
    console.error('Failed to load marker type definitions:', error)
    app.showNotification('Could not load marker types.', 'error')
    return
  }

  // Filter: exclude the current default type (it's on the main Place Marker button)
  // and exclude line-pair behavior (shown as "Line Marker (pair)" separately)
  const defaultTypeId = app.defaultMarkerTypeId || 'builtin-photo-marker'
  const pointTypes = allDefinitions.filter(d =>
    d.behavior === 'point' && d.id !== defaultTypeId
  )
  const lineType = allDefinitions.find(d => d.id === 'builtin-line-marker')

  // Build the popup HTML
  const popupHtml = `
    <div class="type-picker-backdrop" id="custom-type-picker-backdrop"></div>
    <div class="type-picker-popup" id="custom-type-picker-popup">
      <div class="type-picker-header">Select Marker Type</div>
      <div class="type-picker-list">
        ${pointTypes.map(def => `
          <button class="type-picker-item" data-type-id="${def.id}" data-behavior="point">
            <span class="type-picker-icon" style="color: ${def.color || '#6b7280'};">${SHAPE_ICONS[def.shape] || '●'}</span>
            <span class="type-picker-name">${def.name}</span>
            <span class="type-picker-swatch" style="background-color: ${def.color || '#6b7280'};" title="${def.color}"></span>
          </button>
        `).join('')}
        ${lineType
? `
          <div class="type-picker-divider"></div>
          <button class="type-picker-item type-picker-line-item" data-type-id="${lineType.id}" data-behavior="line-pair">
            <span class="type-picker-icon" style="color: ${lineType.color || '#e53e3e'};">${SHAPE_ICONS[lineType.shape] || '◆'}</span>
            <span class="type-picker-name">Line Marker (pair)</span>
            <span class="type-picker-swatch" style="background-color: ${lineType.color || '#e53e3e'};" title="${lineType.color}"></span>
          </button>
        `
: ''}
        <div class="type-picker-divider"></div>
        <button class="type-picker-item type-picker-create-btn" id="type-picker-create-new">
          <span class="type-picker-icon">➕</span>
          <span class="type-picker-name">Create New Type...</span>
        </button>
      </div>
    </div>
  `

  // Create and append popup
  const wrapper = document.createElement('div')
  wrapper.id = 'custom-type-picker'
  wrapper.innerHTML = popupHtml
  document.body.appendChild(wrapper)

  const backdrop = wrapper.querySelector('#custom-type-picker-backdrop')
  const popup = wrapper.querySelector('#custom-type-picker-popup')

  // Position the popup near the Place Custom button
  const placeCustomBtn = document.getElementById('btn-place-custom')
  if (placeCustomBtn) {
    const btnRect = placeCustomBtn.getBoundingClientRect()
    popup.style.position = 'fixed'

    // Measure actual popup height to avoid going offscreen below
    const popupHeight = popup.offsetHeight || 300
    const margin = 8
    const gap = 4
    const spaceBelow = window.innerHeight - btnRect.bottom - gap

    if (spaceBelow >= popupHeight || spaceBelow >= btnRect.top) {
      // Enough space below — position below the button
      popup.style.top = Math.min(btnRect.bottom + gap, window.innerHeight - popupHeight - margin) + 'px'
      popup.style.bottom = 'auto'
    } else {
      // Not enough space below — position above the button
      popup.style.top = 'auto'
      popup.style.bottom = (window.innerHeight - btnRect.top + gap) + 'px'
    }

    // Center or align-left based on available space
    const popupWidth = 280
    let left = btnRect.left
    if (left + popupWidth > window.innerWidth - margin) {
      left = Math.max(margin, window.innerWidth - popupWidth - margin)
    }
    popup.style.left = left + 'px'
  }

  // Dismiss function
  const dismissPicker = () => {
    if (wrapper.parentNode) {
      wrapper.remove()
    }
  }

  // Dismiss on backdrop click
  backdrop.addEventListener('click', dismissPicker)

  // Dismiss on Escape
  const handleKeyDown = (e) => {
    if (e.key === 'Escape') {
      dismissPicker()
      document.removeEventListener('keydown', handleKeyDown)
    }
  }
  document.addEventListener('keydown', handleKeyDown)

  // Handle item clicks
  popup.querySelectorAll('.type-picker-item').forEach(item => {
    item.addEventListener('click', async () => {
      const behavior = item.dataset.behavior
      const typeId = item.dataset.typeId

      dismissPicker()

      if (behavior === 'point') {
        await placeMarker(app, { markerTypeId: typeId })
      } else if (behavior === 'line-pair') {
        await placeLinePair(app)
      }
    })
  })

  // Handle "Create New Type" click
  const createNewBtn = popup.querySelector('#type-picker-create-new')
  if (createNewBtn) {
    createNewBtn.addEventListener('click', async () => {
      dismissPicker()

      const { createMarkerTypeDefinitionModal } = await import('./ui/marker-type-definition-modal.js')
      createMarkerTypeDefinitionModal(app.modalManager, {
        definition: null,
        onSave: async (definitionData) => {
          try {
            await app.storage.addMarkerTypeDefinition(definitionData)
            app.showNotification(`Marker type "${definitionData.name}" created.`, 'success')
            if (app.refreshMarkerTypeDefinitions) {
              app.refreshMarkerTypeDefinitions()
            }
          } catch (error) {
            console.error('Error saving marker type definition:', error)
            app.showNotification('Failed to create marker type.', 'error')
          }
        }
      })
    })
  }

  // Animate in
  requestAnimationFrame(() => {
    backdrop.classList.add('show')
    popup.classList.add('show')
  })
}
