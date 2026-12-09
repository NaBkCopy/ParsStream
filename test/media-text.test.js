import test from 'node:test'
import assert from 'node:assert/strict'

import {audioFromText, audioLabel, fpsFromText, mediaFactsFromText} from '../src/core/media-text.js'
import {buildStreamTitle, sizeFromText, tidyStream} from '../src/core/format.js'

const audio = (text) => audioLabel(audioFromText(text))

test('codecs, in priority order, Latin and Persian names', () => {
    assert.equal(audio('Movie.2160p.TrueHD.7.1.Atmos.AC3.mkv'), 'TrueHD 7.1 Atmos')
    assert.equal(audio('Movie.DTS-X.7.1.mkv'), 'DTS:X 7.1')
    assert.equal(audio('Movie DTS:X 7.1'), 'DTS:X 7.1')
    assert.equal(audio('Movie.DTS-HD.MA.5.1.mkv'), 'DTS-HD MA 5.1')
    assert.equal(audio('Movie DTS-HD Master Audio 7.1'), 'DTS-HD MA 7.1')
    assert.equal(audio('Movie.DTS-HD.mkv'), 'DTS-HD')
    assert.equal(audio('Movie.DTS.5.1.AAC.mkv'), 'DTS 5.1')
    assert.equal(audio('Movie.DDP5.1.mkv'), 'DD+ 5.1')
    assert.equal(audio('Movie.DD+5.1.mkv'), 'DD+ 5.1')
    assert.equal(audio('Movie.E-AC3.mkv'), 'DD+')
    assert.equal(audio('Movie EAC3 6CH'), 'DD+ 5.1')
    assert.equal(audio('Dolby Digital Plus 7.1'), 'DD+ 7.1')
    assert.equal(audio('Movie.DD5.1.mkv'), 'DD 5.1')
    assert.equal(audio('Movie.AC3.mkv'), 'DD')
    assert.equal(audio('صدا: دالبی دیجیتال ۵.۱'), 'DD 5.1')
    assert.equal(audio('دالبی دیجیتال پلاس ۷.۱ اتموس'), 'DD+ 7.1 Atmos')
    assert.equal(audio('دی تی اس'), 'DTS')
    assert.equal(audio('Movie.AAC2.0.mkv'), 'AAC 2.0')
    assert.equal(audio('Movie.FLAC.mkv'), 'FLAC')
    assert.equal(audio('Movie.Opus.mkv'), 'Opus')
    assert.equal(audio('Movie.MP3.mkv'), 'MP3')
    assert.equal(audio('Odd.Add.Dead.2020.1080p.mkv'), null)
})

test('channels right after the codec, with dots turned to spaces, and nCH', () => {
    assert.equal(audio('Movie 1080p WEB-DL DDP5 1 Atmos'), 'DD+ 5.1 Atmos')
    assert.equal(audio('Movie AAC2 0'), 'AAC 2.0')
    assert.equal(audio('Movie DTS-HD MA 7 1'), 'DTS-HD MA 7.1')
    assert.equal(audio('Movie AC3 6CH'), 'DD 5.1')
    assert.equal(audio('Movie 8CH TrueHD'), 'TrueHD 7.1')
    assert.equal(audio('Movie AAC 2CH'), 'AAC 2.0')
})

test('a file size is never read as channels', () => {
    assert.equal(audio('AAC 2.0 GB'), 'AAC')
    assert.equal(audio('AAC 2.0GB'), 'AAC')
    assert.equal(audio('AC3 5.1 گیگ'), 'DD')
    assert.equal(audio('DDP 1.0 GB'), 'DD+')
})

test('Atmos is added, except for DTS:X', () => {
    assert.equal(audio('Movie.DDP5.1.Atmos.mkv'), 'DD+ 5.1 Atmos')
    assert.equal(audio('Movie.TrueHD.Atmos.7.1.mkv'), 'TrueHD 7.1 Atmos')
    assert.equal(audio('Movie.DTS-X.7.1.Atmos.mkv'), 'DTS:X 7.1')
    assert.deepEqual(audioFromText('Atmos'), {codec: null, channels: null, atmos: true})
})

test('frame rate', () => {
    assert.equal(fpsFromText('Movie.1080p.23.976fps.mkv'), 23.976)
    assert.equal(fpsFromText('Movie 1080p 23 976'), 23.976)
    assert.equal(fpsFromText('Movie.23.976.mkv'), 23.976)
    assert.equal(fpsFromText('Movie.24fps.mkv'), 24)
    assert.equal(fpsFromText('25 FPS'), 25)
    assert.equal(fpsFromText('FPS: 30'), 30)
    assert.equal(fpsFromText('50fps'), 50)
    assert.equal(fpsFromText('60 fps'), 60)
    assert.equal(fpsFromText('29.97fps'), 29.97)
    assert.equal(fpsFromText('۲۵ فریم'), 25)
    assert.equal(fpsFromText('Episode 12 25fps'), 25)
})

test('bare 24/25/30/50/60 are not frame rates (episode numbers, years)', () => {
    assert.equal(fpsFromText('Show.S01E24.720p.mkv'), null)
    assert.equal(fpsFromText('Show.2025.Part.30.mkv'), null)
    assert.equal(fpsFromText('Show Episode 60'), null)
    assert.equal(fpsFromText('Movie.2024.1080p.mkv'), null)
    assert.equal(fpsFromText('99fps'), null)
})

test('several texts: the first one that knows wins, later ones fill gaps', () => {
    const f = mediaFactsFromText(['Dune.2024.1080p.DDP.mkv', 'صدا ۵.۱ کانال | 23.976fps'])
    assert.deepEqual(f, {codec: 'DD+', channels: '5.1', atmos: false, fps: 23.976, audio: 'DD+ 5.1'})
    assert.deepEqual(mediaFactsFromText(), {codec: null, channels: null, atmos: false, fps: null, audio: null})
})

test('sizes from labels', () => {
    assert.equal(sizeFromText('1080p - 1.6GB'), '1.6 GB')
    assert.equal(sizeFromText('حجم ۷۰۰ مگ'), '700 MB')
    assert.equal(sizeFromText('no size'), null)
})

test('title read from the URL file name only', () => {
    const s = tidyStream({url: 'https://dl.example.com/m/Dune.Part.Two.2024.1080p.WEB-DL.x265.10bit.DDP5.1.Atmos.Farsi.Dubbed.mkv', behaviorHints: {videoSize: 2.41 * 1024 ** 3}}, {name: 'DigiMoviez'})
    assert.equal(s.name, 'ParsStream\nFull HD')
    assert.equal(s.title, [
        '🎞️ 1080p Full HD · WEB-DL · HEVC 10-bit',
        '🔊 DD+ 5.1 · Dolby Atmos',
        '💾 2.41 GB',
        '🎧 DigiMoviez · Persian Dub',
    ].join('\n'))
    assert.equal(s.audioType, 'dubbed')
})

test('title read from a passed-in caption field', () => {
    const s = tidyStream({url: 'https://x.example/v/abc', title: 'Bot', sourceText: '🎬 Oppenheimer 720p BluRay\n🔊 دالبی دیجیتال ۵.۱ | 23.976fps | دوبله فارسی | حجم ۱.۱۲ گیگ'}, {name: 'Telegram · Mobo'})
    assert.equal(s.title, [
        '🎞️ 720p HD · BluRay',
        '🔊 DD 5.1',
        '🎚️ 23.976 fps',
        '💾 1.12 GB',
        '🎧 Telegram · Mobo · Persian Dub',
    ].join('\n'))
    assert.equal(s.sourceText, undefined, 'the helper field never leaves the addon')
})

test('unknown lines are dropped, never empty or null', () => {
    const s = tidyStream({url: 'https://farsiplex.example/a.mp4', title: 'FarsiPlex\n720p · MP4'}, {name: 'FarsiPlex'})
    assert.equal(s.title, '🎞️ 720p HD · MP4\n🎧 FarsiPlex')
    assert.equal(buildStreamTitle({}), '')
    assert.equal(buildStreamTitle({source: 'X', size: null, quality: null, texts: [null, undefined, '']}), '🎧 X')
    assert.doesNotMatch(tidyStream({url: 'https://a.example/b'}, {name: 'Y'}).title, /null|undefined|··|\.$/)
})

test('4K DTS:X, subtitled and dub + subtitles', () => {
    const uhd = tidyStream({url: 'https://a.example/Movie.2160p.UHD.BluRay.HDR10.DTS-X.7.1.Atmos.Dubbed.mkv', title: 'AslMoviez\n2160p · 18.6 GB'}, {name: 'AslMoviez'})
    assert.equal(uhd.name, 'ParsStream\n4K UHD')
    assert.equal(uhd.title, '🎞️ 2160p 4K UHD · BluRay · HDR10\n🔊 DTS:X 7.1\n💾 18.6 GB\n🎧 AslMoviez · Persian Dub')
    const sub = tidyStream({url: 'https://a.example/Movie.1080p.WEB-DL.AAC2.0.SoftSub.mkv', title: 'Film2Movie · زیرنویس فارسی'}, {name: 'Film2Movie'})
    assert.equal(sub.title, '🎞️ 1080p Full HD · WEB-DL\n🔊 AAC 2.0\n🎧 Film2Movie · Persian Subtitles')
    const both = tidyStream({url: 'https://a.example/a.mkv', title: 'MoboMovies · دوبله فارسی + زیرنویس فارسی\n1080p'}, {name: 'MoboMovies'})
    assert.match(both.title, /🎧 MoboMovies · Persian Dub \+ Subtitles$/)
})

test('tidying twice gives the same title', () => {
    const once = tidyStream({url: 'https://a.example/Movie.1080p.WEB-DL.DDP5.1.Atmos.24fps.Dubbed.mkv', behaviorHints: {videoSize: 2e9}}, {name: 'Site'})
    const twice = tidyStream(once, {name: 'Site'})
    assert.equal(twice.title, once.title)
    assert.equal(twice.name, once.name)
})
