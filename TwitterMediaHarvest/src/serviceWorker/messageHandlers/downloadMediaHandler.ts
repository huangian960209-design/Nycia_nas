/*
 * This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at http://mozilla.org/MPL/2.0/.
 */
import { TweetInfo } from '#domain/valueObjects/tweetInfo'
import {
  DownloadTweetMediaMessage,
  makeErrorResponse,
} from '#libs/webExtMessage'
import {
  DownloadTweetMedia,
  type InfraProvider,
} from '../../applicationUseCases/downloadTweetMedia'
import type { MessageContextHandler } from '../messageRouter'

const downloadMessageHandler = (
  infra: InfraProvider
): MessageContextHandler => {
  const downloadTweetMedia = new DownloadTweetMedia(infra)

  return async ctx => {
    const { error, value: message } = DownloadTweetMediaMessage.validate(
      ctx.message
    )
    if (error) return ctx.response(makeErrorResponse(error.message))

    const isOk = await downloadTweetMedia.process({
      tweetInfo: new TweetInfo(message.payload),
      xTransactionIdProvider: undefined,
    })

    return ctx.response(
      isOk
        ? message.makeResponse(true)
        : message.makeResponse(false, 'Failed to download media.')
    )
  }
}

export default downloadMessageHandler
