# Avoimet tietolähteet yritystiedoille (tarkistettu 20.12.2026)

Tähän on koottu lähteitä, joiden käyttöoikeudet sallivat tietojen haun ja tallentamisen omaan tietokantaan. Tarkista lisenssi ja käyttöehdot aina uudelleen ennen tuotantoa.

## Suositellut lähteet

| Lähde | Mitä saa | Rajapinta / lataus | Lisenssi ja käyttöoikeus | Huomiot |
| --- | --- | --- | --- | --- |
| **PRH/YTJ avoin data** | Yrityksen perustiedot: nimi, Y-tunnus, yritysmuoto, toimiala, verkkosivu, tila, osoite; koko rekisteri päivittäin | `GET https://avoindata.prh.fi/opendata-ytj-api/v3/companies?businessId=...`; `GET .../all_companies` (päivittäinen ZIP/JSON); `.../description`, `.../post_codes` | **CC BY 4.0**, maksuton, ei avainta | Käytössä jo keräimessä. `all_companies` sopii rekisterin kokonaishakuun. Ei liikevaihtoa tai tulosta. |
| **PRH XBRL avoin data** | Digitaaliset tilinpäätökset (iXBRL/XML) ja niiden tunnusluvut | `GET https://avoindata.prh.fi/opendata-xbrl-api/v3/financials?businessId=...`; `.../financial`; `.../all_financials`; `.../all_financial_statements` | **CC BY 4.0**, maksuton, ei avainta | Käytössä jo keräimessä. Kattaa vain XBRL-muotoisesti ilmoitetut tilinpäätökset (aiemmissa testeissä suurten IT-yhtiöiden osalta heikko kattavuus). |
| **PRH kaupparekisterin rekisteröidyt ilmoitukset (KREK)** | Yrityksen perustiedot ja rekisteröidyt ilmoitukset: rekisteröintipäivä, ilmoitusten aiheet, muutokset | `GET https://avoindata.prh.fi/opendata-registerednotices-api/v3/{businessId}`; `GET .../` (haku eri tekijöillä); `GET .../publicnotices/{recordYear}/{recordNumber}`; `.../description` | **CC BY 4.0**, maksuton, ei avainta | Päivitetään kerran vuorokaudessa; ilmoituksia 7.11.2014 alkaen; ei sisällä yksityisiä elinkeinonharjoittajia. Hyvä muutos-/signaalilähde. |
| **Verohallinto: yhteisöjen tuloverotuksen julkiset tiedot** | Yrityskohtaiset julkiset verotustiedot: verovuosi, Y-tunnus, nimi, verotuskunta, verotettava tulo, maksuunpannut verot yhteensä, veronpalautus, jäännösvero | Vuosittaiset CSV:t: https://www.vero.fi/tietoa-verohallinnosta/tilastot/avoin_dat/ (esim. 2025: ~27 Mt) | **CC BY 4.0**, maksuton | Julkaistaan verovuotta seuraavan vuoden marraskuun alussa. Ei liikevaihto eikä tilikauden tulos; verotettava tulo ja verot ovat eri asia. Yhdistä Y-tunnuksella. |
| **Business Finland -rahoitustiedot** | Myönnetty ja maksettu rahoitus organisaatio- ja projektitasolla; haku vuoden, toimialan, koon, maakunnan mukaan | https://www.businessfinland.fi/tietoa-meista/tulokset-ja-vaikutukset/rahoitustiedot/ (Qlik-tietopankki; vienti HTML/Excel/PDF) | Julkaistaan **avoimena aineistona**, mutta nimettyä APIa tai CC-lisenssiä ei löytynyt | Ei dokumentoitua APIa; automaattinen haku vaatisi selainautomaation tai erillisen sopimuksen Business Finlandin kanssa. Varmista käyttöehdot ennen tallentamista. |
| **TED (EU:n julkiset hankinnat)** | EU-hankintailmoitukset XML:nä ja hakuna; myös Suomen ilmoitukset | `POST https://api.ted.europa.eu/v3/notices/search` (ei autentikointia); XML-päivä-/kuukausipaketit ja RSS | Hankintailmoitukset **vapaasti uudelleenkäytettävissä kaupallisesti ja ei-kaupallisesti**; sivuston editorialinen sisältö CC BY 4.0; metadata CC0 | Credit ja muutokset ilmoitettava editorialisen sisällön osalta. Hyvä laajennus Hilman rinnalle; huomioi Hilman omaa käyttöä koskevat tiukemmat ehdot. |
| **Wikidata** | Yrityksen perustietoja, toimiala, verkkosivu, joskus liikevaihto/henkilöstö | SPARQL `https://query.wikidata.org/sparql` | **CC0** | Harva ja epätäydellinen; vain täydentävä lähde, ei ensisijainen taloustietolähde. |

## Lähteet, jotka eivät sovellu ilmaiseen omaan tietokantaan

- **Tilastokeskuksen Tilinpäätöstilastot / Yritysrekisterin tietopoiminnat:** yritystason tiedot ovat maksullisia ja tilinpäätöstilastot ovat toimialatasoisia/aggregioituja. Ilmainen StatFin-rajapinta sisältää pääosin aggregaatteja, ei yrityskohtaisia tietoja.
- **PRH Virre:** kattavat tilinpäätösasiakirjat maksullisia; ilmainen avoin data kattaa vain XBRL-muotoiset tilinpäätökset.
- **Finder, Asiakastieto, Kauppalehti/Talouselämä, OpenCorporates ym.:** maksullisia tai käyttöehdot kieltävät automaattisen keräämisen/tallentamisen ilman lisenssiä. Ei kannata rakentaa näiden varaan.
- **Yritysten verkkosivujen scrapaus, RSS- ja uutishaut:** ei avointa lisenssiä; tekijänoikeus/TDM-tulkinnat epävarmoja. Poistettiin keräimestä.
- **Bing News RSS:** käyttöehdot rajoittavat ei-kaupalliseen RSS-aggregaatioon; ei sovi tuotantoon.

## Ehdotettu järjestys keräimen laajennuksille

1. **PRH YTJ `all_companies`** rekisterin perusdatan päivitykseen (kaikki yritykset kerralla).
2. **PRH KREK -ilmoitukset** muutos- ja uutuussignaaleihin (esim. uusi yritys, toimialan muutos, rekisterimerkinnät).
3. **Verohallinnon vuosittainen CSV** taloudelliseksi signaaliksi (verotettava tulo, verot) Y-tunnuksella yhdistettynä.
4. **PRH XBRL `all_financials` / `all_financial_statements`** dokumenttien hakuun siltä osin kuin digitaalisia tilinpäätöksiä on saatavilla.
5. **Hilman lisärajapinnat** (hankintasuunnitelmat, batch-luku, mahdollisesti hakuidxin voittajakentät) vain Hilman lukurajapinnan käyttöehtojen puitteissa; katso `docs/hilma-api.md`.
6. **Business Finland ja TED** vasta, kun käyttöoikeudet/tallennus on varmistettu; TED sopii hyvin EU-laajuiseen hankintadataan.
