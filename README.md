# PDF Asztal

Egyszerű, magyar nyelvű PDF-szerkesztő Windowsra és Macre. Internet nélkül is működik: a fájljaid nem hagyják el a számítógépet, és az eredetik nem változnak meg, hacsak mentéskor nem írja felül őket.

![A PDF Asztal két megnyitott fájllal](docs/kepernyokep.png)

## Letöltés

| Géped | Letöltés |
|---|---|
| **Windows** 10 vagy 11 | [PDF-Asztal-Windows.exe](https://github.com/Knadea/pdf/releases/latest/download/PDF-Asztal-Windows.exe) |
| **Mac**, macOS 13 vagy újabb (Apple és Intel processzor) | [PDF-Asztal-Mac.dmg](https://github.com/Knadea/pdf/releases/latest/download/PDF-Asztal-Mac.dmg)<br>**Nem indul el? [Így engedélyezd](#macen-ha-nem-indul-el-így-engedélyezd)** |

### Macen: ha nem indul el, így engedélyezd

A Mac az első indításkor letiltja a programot, mert nincs fizetős Apple-tanúsítványa. Ez nem hiba, és csak egyszer kell engedélyezni:

1. Nyisd meg a letöltött fájlt, és húzd a **PDF Asztal** ikont az **Alkalmazások** mappába.
2. Indítsd el a programot. Megjelenik, hogy a Mac nem tudja ellenőrizni: kattints a **Kész** gombra (ne a Kukába helyezésre).
3. Kattints bal felül az **Apple menüre**, majd **Rendszerbeállítások › Adatvédelem és biztonság**.
4. Görgess le a **Biztonság** részhez. A PDF Asztal neve mellett kattints a **Megnyitás mindenképp** gombra.
5. Írd be a Mac jelszavát, és erősítsd meg a megnyitást. Innentől rendesen indul.

Ha nincs ott a gomb, indítsd el újra a programot, és nézd meg ismét: a gomb az indítási kísérlet után nagyjából egy órán át látszik.

### Windowson

1. Nyisd meg a letöltött fájlt.
2. Ha megjelenik „A Windows megvédte a számítógépet” ablak: **További információ**, majd **Futtatás mindenképpen**.
3. A program magától települ és elindul, az asztalra ikon kerül.

### Legyen ez az alapértelmezett PDF-olvasó

A program magától nem állítja át, hogy mi nyissa meg a PDF-eket. Ha szeretnéd, hogy dupla kattintásra ez induljon:

- **Mac:** a Finderben kattints jobb gombbal egy PDF-re, **Infó megjelenítése**, a **Megnyitás** résznél válaszd a PDF Asztalt, majd **Összes módosítása**.
- **Windows:** kattints jobb gombbal egy PDF-re, **Társítás** (vagy **Megnyitás ezzel**) › **Másik alkalmazás választása**, válaszd a PDF Asztalt, majd **Mindig**.

## Frissítés

Az 1.2-es verziótól a program induláskor megnézi, van-e újabb kiadás. Ha van, a háttérben letölti, és kilépéskor magától telepíti, vagy a **Frissítés most** gombra azonnal. Ez az egyetlen dolog, amihez az internetet használja: a GitHubról tölt le, a fájljaidból semmit nem küld el. Internet nélkül ugyanúgy elindul.

Az 1.0-t és az 1.1-et még kézzel kell lecserélni: töltsd le és telepítsd az újat ugyanúgy, mint először.

## Mit tud?

- **Olvasás:** egy PDF megnyitásakor egyszerű megtekintő jelenik meg: görgetés, nagyítás, keresés (ékezetek nélkül is), szöveg másolása, nyomtatás. Oldalt a lapok kis képei (és ha van, a tartalomjegyzék) segítenek gyorsan odaugrani; az **Oldalsáv** gomb elrejti. A **Szerkesztés** gombbal érhető el minden más eszköz.
- **Űrlapkitöltés:** a kitölthető PDF-ek mezőibe a megtekintőben írhatsz, a négyzeteket kattintással pipálhatod ki. A kitöltött mezők később is átírhatók.
- **Egyesítés:** húzz be több PDF-et vagy képet (JPG, PNG), a lapok egymás után jelennek meg.
- **Átrendezés:** fogd meg a lapot, és húzd a helyére. Több kijelölt lap egyszerre is mozgatható.
- **Törlés, forgatás, másolat, csere:** jelöld ki a lapokat, és válassz az alsó sávból.
- **Szöveg átírása:** az Oldal szerkesztése gomb után kattints egy meglévő sorra, és írd át. Beszkennelt lapon előbb a Szövegfelismerés kell.
- **Írás a lapra:** új szöveg, választható betűtípussal, félkövéren, dőlten vagy aláhúzva; kiemelés, szabadkézi rajz vagy aláírás.
- **Kitakarás:** a letakart rész a mentett fájlból végleg kikerül, nem lehet kimásolni. Az ilyen oldal képként kerül az új fájlba.
- **Szétszedés:** minden oldal külön fájlba, adott oldalszámonként vagy megadott részekre.
- **Fotóból szép PDF:** ha lefotózott papírt nyitsz meg, a program megkeresi a lapot, kiegyenesíti, levágja a szélét és kivilágosítja. A sarkokat kézzel is igazíthatod.
- **Oldalszám és vízjel:** minden lapra egyszerre, több elrendezésben. Átrendezéskor a számok maguktól igazodnak.
- **Mentés Wordbe, képekbe, szövegbe:** a Mentés ablakban választható: PDF, Word, képek (JPG vagy PNG, laponként egy) vagy sima szöveg. A Wordben a szöveg szabadon átírható, a beszkennelt lapoké is; az összetettebb elrendezés és a táblázatok kicsit eltérhetnek. Macen a Pages is megnyitja a Word-fájlt: jobb gomb a fájlon, majd **Megnyitás ezzel › Pages**.
- **Jelszó:** mentéskor jelszót adhatsz a fájlnak. Jelszavas fájlt megnyitva és újra elmentve a jelszó le is vehető.
- **Tömörítés:** két fokozat, vagy megadhatod, legfeljebb mekkora legyen a fájl (KB vagy MB). Mentés után látszik az új méret.
- **Szövegfelismerés (OCR):** a beszkennelt oldalak szövege kereshető, másolható és átírható lesz, magyarul és angolul.
- Jelszóval védett PDF-et is megnyit, ha tudod a jelszót.

Az átírás soronként működik: a szöveg nem tördelődik át a következő sorba. Az átírt sor megtartja az eredeti betűtípusát, méretét és színét. Ha a lapon a szöveg csak kép, vagy egy új betű hiányzik a PDF betűtípusából, a hozzá leghasonlóbb beépítettet kapja. Az eredeti aláhúzás a helyén marad, nem mozdul el az átírt szöveggel.

Digitálisan aláírt PDF szerkesztése után az aláírás érvényét veszti, ezért az eredetit mindig őrizd meg.

## Fejlesztőknek

```
npm ci
npx install-electron   # csak helyi futtatáshoz
npm start
npm test               # egységtesztek
npm run build && npm run test:app   # a teljes program végigkattintása
```

Új kiadáshoz emeld a verziót a `package.json`-ban, és tedd a `main` ágra: a GitHub Actions elkészíti a telepítőket, kipróbálja a kész programot Windowson és Macen, majd közzéteszi a kiadást.

## Felhasználás

Copyright © 2026 Knadea. **Minden jog fenntartva.**

Az alkalmazást bárki ingyen letöltheti innen és használhatja. A forráskódot, a programot, a nevét és az ikonját viszont előzetes írásos engedély nélkül tilos lemásolni, módosítani, más projektben felhasználni, továbbterjeszteni vagy eladni. A részletek a [LICENSE](LICENSE) fájlban vannak. A beépített nyílt forrású összetevőkre a saját licencük érvényes, ezek a [LICENCEK.txt](LICENCEK.txt) fájlban olvashatók. Mindkettő megnézhető a programban is: kezdőlap, **Névjegy és licencek**.
