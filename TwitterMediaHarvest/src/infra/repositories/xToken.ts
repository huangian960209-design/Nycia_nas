/*
 * This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at http://mozilla.org/MPL/2.0/.
 */
import type { ITwitterTokenRepository } from '#domain/repositories/twitterToken'
import { TwitterToken } from '#domain/valueObjects/twitterToken'
import { cookies } from 'webextension-polyfill'

const X_URL = 'https://x.com'
const X_DOMAIN = 'x.com'

export class XTokenRepo implements ITwitterTokenRepository {
  async getByName(name: string): Promise<TwitterToken | undefined> {
    const cookie = await (
      __FIREFOX__
        ? getFirefoxCookie(name)
        : cookies.get({ url: X_URL, name: name })
    ).catch(error => {
      // eslint-disable-next-line no-console
      console.error(error)
      return undefined
    })

    return cookie
      ? new TwitterToken({ name: cookie.name, value: cookie.value })
      : undefined
  }

  async getCsrfToken(): Promise<TwitterToken | undefined> {
    return this.getByName('ct0')
  }

  async getGuestToken(): Promise<TwitterToken | undefined> {
    return this.getByName('gt')
  }
}

const getFirefoxCookie = async (name: string) => {
  const found = await cookies.getAll({
    url: X_URL,
    name: name,
    firstPartyDomain: null,
  })
  return found.find(cookie => cookie.firstPartyDomain === X_DOMAIN) ?? found[0]
}
