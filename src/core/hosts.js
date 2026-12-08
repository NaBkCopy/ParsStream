// Host lists that several parts of the addon share.

const endsWithHost = (host, list) => {
    const h = String(host || '').toLowerCase().replace(/^www\./, '')
    return list.some((d) => h === d || h.endsWith(`.${d}`))
}

/** F2Media's site addresses (they change domain now and then; add new ones here). */
export const F2MEDIA_HOSTS = ['film2med.top', 'myf2m.info', 'film2media.top', 'film2media.pw']
export const isF2MediaHost = (host) => endsWithHost(host, F2MEDIA_HOSTS)

/** Other sites whose pages the relay may fetch (they block some cloud networks). */
export const RELAY_EXTRA_HOSTS = ['cartoonflix.ir', 'persianhive.com']
export const isRelayHost = (host) => isF2MediaHost(host) || endsWithHost(host, RELAY_EXTRA_HOSTS)
