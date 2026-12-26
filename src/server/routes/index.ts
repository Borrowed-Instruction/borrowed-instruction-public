// The route table: every API route, each made with defineRoute. The app is built from this list only,
// and anything not on it answers "not found".
import { activityRoute, activitySeenRoute } from './activity.js'
import { code, confirm, reset, signIn, signOut } from './auth.js'
import {
  addLabelRoute,
  deleteLabelRoute,
  deletePictureRoute,
  deleteReadingRoute,
  editDetailsRoute,
  flagRoute,
  likeReadingRoute,
  myPictureRoute,
  removalRoute,
  restoreReadingRoute,
  savePictureRoute,
  unlikeReadingRoute,
  unsavePictureRoute,
  writeReadingRoute,
} from './contributing.js'
import { define } from './define.js'
import type { Route } from './define-route.js'
import { health } from './health.js'
import { articleRoute, articlesRoute, fieldRoute, homeRoute, labelsRoute, pictureRoute } from './library.js'
import { runJobs } from './jobs.js'
import { drawHandle, me, startTwoFactor, turnOffTwoFactor, turnOnTwoFactor, updateMe } from './me.js'
import { myFieldRoute } from './my-field.js'
import { drawRoute } from './reading-mode.js'
import { checkUploadRoute, closeUploadRoute, completeUploadRoute, startUploadRoute, uploadStatusRoute } from './uploads.js'

export const routes: readonly Route[] = [
  health,
  signIn,
  code,
  signOut,
  confirm,
  reset,
  me,
  updateMe,
  drawHandle,
  startTwoFactor,
  turnOnTwoFactor,
  turnOffTwoFactor,
  define,
  labelsRoute,
  fieldRoute,
  pictureRoute,
  homeRoute,
  articlesRoute,
  articleRoute,
  runJobs,
  startUploadRoute,
  checkUploadRoute,
  completeUploadRoute,
  closeUploadRoute,
  uploadStatusRoute,
  myPictureRoute,
  addLabelRoute,
  deleteLabelRoute,
  removalRoute,
  writeReadingRoute,
  deleteReadingRoute,
  restoreReadingRoute,
  likeReadingRoute,
  unlikeReadingRoute,
  savePictureRoute,
  unsavePictureRoute,
  flagRoute,
  editDetailsRoute,
  deletePictureRoute,
  myFieldRoute,
  activityRoute,
  activitySeenRoute,
  drawRoute,
]
