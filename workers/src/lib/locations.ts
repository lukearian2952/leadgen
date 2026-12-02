// Ported from v1 `_shared/owner-patterns.ts`: metro and state -> city lists.
// The async AI-expanding variant is dropped. A location we cannot expand
// statically becomes a single-city query rather than a network call inside a
// helper, and Long Island / metro phrasings are already in the tables.

// Metro / region → the cities a discovery run actually searches.
//
// ── Why these lists are long ─────────────────────────────────────────────────
//
// They used to be 6–10 entries each, and that single fact was the largest
// yield bug in the pipeline. `maps:discover` batches `MAPS_MAX_QUERIES` (36)
// cities at a time and queues another batch only while cities remain, so a
// 10-city metro produced exactly one batch of 10 queries and then declared
// "cities exhausted" — whatever `target_count` said. A "med spa / Los Angeles"
// run asking for 500 businesses searched ten cities, returned 19 rows and
// finished in three minutes, while "med spa / Long Island" asked for 100 and
// searched thirty. Long Island out-discovered Los Angeles 7:1 purely because
// someone had typed more towns into this file.
//
// So a metro list is now sized to the metro: enough cities that
// `target_count` — not the length of a literal — is what stops discovery.
// Neighbourhoods count. Google Maps ranks by proximity to the search string,
// so "med spa in Sherman Oaks" and "med spa in Los Angeles" return
// substantially different sets, and the dedupe on place_id makes the overlap
// free.
//
// ── Why every city carries a state code ──────────────────────────────────────
//
// "Glendale" is in California, Arizona and Wisconsin; "Pasadena" is in
// California and Texas. The scrape is scoped by exit IP, not by the query, so
// a bare city name silently pulled the wrong state's businesses into a run —
// which the state filter then dropped, after paying residential bytes for
// them. Suffixing the state is one token per query and removes the ambiguity
// at the source.

export const LOCATION_MAP: Record<string, string[]> = {
  // Sub-state regions. geo.ts already resolves these for scoping; without a
  // matching expansion entry they collapse to a single query and starve the
  // scrape. Long Island = Nassau + Suffolk, largest towns first.
  'long island': ['Garden City NY', 'Hicksville NY', 'Huntington NY', 'Massapequa NY', 'Great Neck NY', 'Manhasset NY', 'Syosset NY', 'Plainview NY', 'Levittown NY', 'Mineola NY', 'Rockville Centre NY', 'Freeport NY', 'Long Beach NY', 'Valley Stream NY', 'Hempstead NY', 'Westbury NY', 'Farmingdale NY', 'Melville NY', 'Commack NY', 'Smithtown NY', 'Babylon NY', 'Islip NY', 'Bay Shore NY', 'Patchogue NY', 'Riverhead NY', 'Southampton NY', 'Port Jefferson NY', 'Stony Brook NY', 'Ronkonkoma NY', 'Deer Park NY'],
  'nassau county': ['Garden City NY', 'Hicksville NY', 'Massapequa NY', 'Great Neck NY', 'Manhasset NY', 'Syosset NY', 'Levittown NY', 'Mineola NY', 'Rockville Centre NY', 'Freeport NY', 'Long Beach NY', 'Valley Stream NY', 'Hempstead NY', 'Westbury NY'],
  'suffolk county': ['Huntington NY', 'Melville NY', 'Commack NY', 'Smithtown NY', 'Babylon NY', 'Islip NY', 'Bay Shore NY', 'Patchogue NY', 'Riverhead NY', 'Southampton NY', 'Port Jefferson NY', 'Stony Brook NY', 'Ronkonkoma NY', 'Deer Park NY', 'Farmingdale NY'],
  'westchester': ['White Plains NY', 'Yonkers NY', 'New Rochelle NY', 'Mount Vernon NY', 'Scarsdale NY', 'Rye NY', 'Harrison NY', 'Mamaroneck NY', 'Port Chester NY', 'Tarrytown NY'],
  'hudson valley': ['Poughkeepsie NY', 'Newburgh NY', 'Kingston NY', 'Middletown NY', 'Nyack NY', 'Beacon NY', 'New Paltz NY', 'Fishkill NY'],

  // Metros, deep enough that target_count is the binding constraint.
  'los angeles': ['Los Angeles CA', 'Downtown Los Angeles CA', 'West Los Angeles CA', 'Beverly Hills CA', 'West Hollywood CA', 'Hollywood CA', 'Santa Monica CA', 'Culver City CA', 'Venice CA', 'Marina del Rey CA', 'Playa Vista CA', 'Brentwood CA', 'Westwood CA', 'Pacific Palisades CA', 'Malibu CA', 'Sherman Oaks CA', 'Studio City CA', 'Encino CA', 'Tarzana CA', 'Woodland Hills CA', 'Calabasas CA', 'Van Nuys CA', 'North Hollywood CA', 'Burbank CA', 'Glendale CA', 'Pasadena CA', 'South Pasadena CA', 'Arcadia CA', 'Monrovia CA', 'Alhambra CA', 'San Gabriel CA', 'Monterey Park CA', 'Rosemead CA', 'El Monte CA', 'West Covina CA', 'Covina CA', 'Glendora CA', 'Azusa CA', 'Diamond Bar CA', 'Pomona CA', 'Claremont CA', 'Whittier CA', 'Downey CA', 'Norwalk CA', 'La Mirada CA', 'Cerritos CA', 'Lakewood CA', 'Long Beach CA', 'Signal Hill CA', 'Torrance CA', 'Redondo Beach CA', 'Hermosa Beach CA', 'Manhattan Beach CA', 'El Segundo CA', 'Inglewood CA', 'Hawthorne CA', 'Gardena CA', 'Carson CA', 'San Pedro CA', 'Compton CA', 'Lynwood CA', 'South Gate CA', 'Huntington Park CA', 'Bell Gardens CA', 'Montebello CA', 'Paramount CA', 'Bellflower CA', 'Baldwin Park CA', 'Temple City CA', 'Santa Clarita CA', 'Valencia CA', 'Northridge CA', 'Chatsworth CA', 'Granada Hills CA', 'Silver Lake CA', 'Los Feliz CA', 'Echo Park CA', 'Koreatown CA', 'Mid-Wilshire CA', 'Century City CA'],
  'orange county': ['Irvine CA', 'Newport Beach CA', 'Costa Mesa CA', 'Huntington Beach CA', 'Newport Coast CA', 'Laguna Beach CA', 'Laguna Niguel CA', 'Mission Viejo CA', 'Aliso Viejo CA', 'Lake Forest CA', 'Tustin CA', 'Orange CA', 'Anaheim CA', 'Santa Ana CA', 'Fullerton CA', 'Brea CA', 'Yorba Linda CA', 'Placentia CA', 'Buena Park CA', 'Cypress CA', 'Los Alamitos CA', 'Seal Beach CA', 'Fountain Valley CA', 'Garden Grove CA', 'Westminster CA', 'Stanton CA', 'San Clemente CA', 'San Juan Capistrano CA', 'Dana Point CA', 'Rancho Santa Margarita CA', 'Ladera Ranch CA'],
  'san francisco': ['San Francisco CA', 'Pacific Heights CA', 'Marina District CA', 'Noe Valley CA', 'Mission District CA', 'Daly City CA', 'South San Francisco CA', 'San Mateo CA', 'Burlingame CA', 'San Bruno CA', 'Millbrae CA', 'Redwood City CA', 'Menlo Park CA', 'Palo Alto CA', 'Mountain View CA', 'Sunnyvale CA', 'Santa Clara CA', 'San Jose CA', 'Campbell CA', 'Los Gatos CA', 'Cupertino CA', 'Saratoga CA', 'Milpitas CA', 'Fremont CA', 'Union City CA', 'Hayward CA', 'San Leandro CA', 'Castro Valley CA', 'Oakland CA', 'Alameda CA', 'Berkeley CA', 'Emeryville CA', 'Piedmont CA', 'Walnut Creek CA', 'Danville CA', 'Pleasanton CA', 'Dublin CA', 'Livermore CA', 'Concord CA', 'Lafayette CA', 'Orinda CA', 'San Ramon CA', 'Richmond CA', 'San Rafael CA', 'Mill Valley CA', 'Novato CA', 'Corte Madera CA', 'Sausalito CA', 'Larkspur CA'],
  'san diego': ['San Diego CA', 'La Jolla CA', 'Del Mar CA', 'Encinitas CA', 'Carlsbad CA', 'Oceanside CA', 'Vista CA', 'San Marcos CA', 'Escondido CA', 'Poway CA', 'Rancho Bernardo CA', 'Rancho Santa Fe CA', 'Solana Beach CA', 'Chula Vista CA', 'National City CA', 'Coronado CA', 'Imperial Beach CA', 'El Cajon CA', 'La Mesa CA', 'Santee CA', 'Lemon Grove CA', 'Spring Valley CA', 'Point Loma CA', 'Pacific Beach CA', 'Mission Valley CA', 'Hillcrest CA', 'Carmel Valley CA', 'Scripps Ranch CA', 'Bonita CA'],
  'sacramento': ['Sacramento CA', 'Roseville CA', 'Rocklin CA', 'Folsom CA', 'El Dorado Hills CA', 'Elk Grove CA', 'Davis CA', 'Woodland CA', 'Citrus Heights CA', 'Rancho Cordova CA', 'Carmichael CA', 'Fair Oaks CA', 'Granite Bay CA', 'Lincoln CA', 'Auburn CA', 'West Sacramento CA', 'Natomas CA', 'Vacaville CA', 'Fairfield CA', 'Yuba City CA'],
  'new york city': ['Manhattan NY', 'Upper East Side NY', 'Upper West Side NY', 'Midtown Manhattan NY', 'Tribeca NY', 'SoHo NY', 'Chelsea NY', 'Greenwich Village NY', 'Financial District NY', 'Harlem NY', 'Murray Hill NY', 'Gramercy NY', 'Brooklyn NY', 'Williamsburg NY', 'Park Slope NY', 'Brooklyn Heights NY', 'Bay Ridge NY', 'Bushwick NY', 'Dumbo NY', 'Greenpoint NY', 'Queens NY', 'Astoria NY', 'Long Island City NY', 'Flushing NY', 'Forest Hills NY', 'Jackson Heights NY', 'Bayside NY', 'Bronx NY', 'Riverdale NY', 'Staten Island NY'],
  'chicago': ['Chicago IL', 'River North IL', 'Lincoln Park IL', 'Wicker Park IL', 'Gold Coast IL', 'West Loop IL', 'Lakeview IL', 'Logan Square IL', 'Hyde Park IL', 'Evanston IL', 'Oak Park IL', 'Skokie IL', 'Wilmette IL', 'Winnetka IL', 'Highland Park IL', 'Northbrook IL', 'Glenview IL', 'Des Plaines IL', 'Park Ridge IL', 'Arlington Heights IL', 'Schaumburg IL', 'Palatine IL', 'Hoffman Estates IL', 'Elmhurst IL', 'Oak Brook IL', 'Naperville IL', 'Aurora IL', 'Wheaton IL', 'Downers Grove IL', 'Lombard IL', 'Joliet IL', 'Orland Park IL', 'Tinley Park IL', 'Oak Lawn IL', 'Berwyn IL', 'Cicero IL', 'Elgin IL', 'Waukegan IL', 'Lake Forest IL'],
  'houston': ['Houston TX', 'River Oaks TX', 'Montrose TX', 'The Heights TX', 'Midtown Houston TX', 'Galleria Houston TX', 'Memorial Houston TX', 'West University Place TX', 'Bellaire TX', 'Sugar Land TX', 'Missouri City TX', 'Stafford TX', 'Pearland TX', 'Friendswood TX', 'League City TX', 'Clear Lake TX', 'Webster TX', 'Katy TX', 'Cypress TX', 'Spring TX', 'The Woodlands TX', 'Conroe TX', 'Tomball TX', 'Humble TX', 'Kingwood TX', 'Baytown TX', 'Pasadena TX', 'Deer Park TX', 'La Porte TX', 'Richmond TX', 'Rosenberg TX'],
  'dallas': ['Dallas TX', 'Uptown Dallas TX', 'Highland Park TX', 'University Park TX', 'Preston Hollow TX', 'Oak Lawn TX', 'Plano TX', 'Frisco TX', 'McKinney TX', 'Allen TX', 'Richardson TX', 'Garland TX', 'Rowlett TX', 'Mesquite TX', 'Irving TX', 'Las Colinas TX', 'Grapevine TX', 'Southlake TX', 'Colleyville TX', 'Coppell TX', 'Carrollton TX', 'Lewisville TX', 'Flower Mound TX', 'Denton TX', 'Fort Worth TX', 'Arlington TX', 'Mansfield TX', 'Grand Prairie TX', 'Euless TX', 'Bedford TX', 'Hurst TX', 'Keller TX', 'North Richland Hills TX', 'Rockwall TX'],
  'austin': ['Austin TX', 'Downtown Austin TX', 'South Congress TX', 'Westlake Hills TX', 'Tarrytown TX', 'Mueller TX', 'Round Rock TX', 'Cedar Park TX', 'Leander TX', 'Georgetown TX', 'Pflugerville TX', 'Hutto TX', 'Kyle TX', 'Buda TX', 'San Marcos TX', 'Lakeway TX', 'Bee Cave TX', 'Dripping Springs TX', 'Manor TX', 'Bastrop TX'],
  'san antonio': ['San Antonio TX', 'Alamo Heights TX', 'Stone Oak TX', 'Shavano Park TX', 'Hollywood Park TX', 'Terrell Hills TX', 'Boerne TX', 'Schertz TX', 'Cibolo TX', 'Converse TX', 'Universal City TX', 'Live Oak TX', 'Selma TX', 'Helotes TX', 'Leon Valley TX', 'New Braunfels TX', 'Seguin TX', 'Bulverde TX', 'Castle Hills TX'],
  'phoenix': ['Phoenix AZ', 'Scottsdale AZ', 'Old Town Scottsdale AZ', 'Paradise Valley AZ', 'Tempe AZ', 'Mesa AZ', 'Gilbert AZ', 'Chandler AZ', 'Glendale AZ', 'Peoria AZ', 'Surprise AZ', 'Goodyear AZ', 'Avondale AZ', 'Buckeye AZ', 'Queen Creek AZ', 'Ahwatukee AZ', 'Arcadia Phoenix AZ', 'Cave Creek AZ', 'Carefree AZ', 'Fountain Hills AZ', 'Anthem AZ', 'Litchfield Park AZ', 'Sun City AZ', 'Apache Junction AZ', 'Maricopa AZ'],
  'denver': ['Denver CO', 'Cherry Creek CO', 'LoDo CO', 'RiNo CO', 'Highlands Denver CO', 'Washington Park CO', 'Aurora CO', 'Lakewood CO', 'Littleton CO', 'Englewood CO', 'Greenwood Village CO', 'Centennial CO', 'Highlands Ranch CO', 'Parker CO', 'Castle Rock CO', 'Lone Tree CO', 'Arvada CO', 'Westminster CO', 'Thornton CO', 'Broomfield CO', 'Northglenn CO', 'Golden CO', 'Boulder CO', 'Louisville CO', 'Superior CO', 'Erie CO', 'Longmont CO', 'Wheat Ridge CO'],
  'seattle': ['Seattle WA', 'Capitol Hill Seattle WA', 'Ballard WA', 'Fremont Seattle WA', 'Queen Anne WA', 'South Lake Union WA', 'West Seattle WA', 'Bellevue WA', 'Kirkland WA', 'Redmond WA', 'Sammamish WA', 'Issaquah WA', 'Renton WA', 'Kent WA', 'Federal Way WA', 'Auburn WA', 'Tukwila WA', 'Burien WA', 'Shoreline WA', 'Edmonds WA', 'Lynnwood WA', 'Bothell WA', 'Mill Creek WA', 'Everett WA', 'Mercer Island WA', 'Woodinville WA', 'Tacoma WA', 'Puyallup WA', 'Gig Harbor WA'],
  'portland': ['Portland OR', 'Pearl District OR', 'Northwest Portland OR', 'Southeast Portland OR', 'Beaverton OR', 'Hillsboro OR', 'Tigard OR', 'Tualatin OR', 'Lake Oswego OR', 'West Linn OR', 'Oregon City OR', 'Milwaukie OR', 'Gresham OR', 'Happy Valley OR', 'Clackamas OR', 'Wilsonville OR', 'Sherwood OR', 'Forest Grove OR', 'Vancouver WA'],
  'miami': ['Miami FL', 'Brickell FL', 'Coral Gables FL', 'Coconut Grove FL', 'Miami Beach FL', 'South Beach FL', 'Aventura FL', 'Sunny Isles Beach FL', 'Bal Harbour FL', 'North Miami FL', 'North Miami Beach FL', 'Doral FL', 'Hialeah FL', 'Kendall FL', 'Pinecrest FL', 'Palmetto Bay FL', 'Homestead FL', 'Key Biscayne FL', 'Miami Lakes FL', 'Hollywood FL', 'Hallandale Beach FL', 'Fort Lauderdale FL', 'Plantation FL', 'Sunrise FL', 'Weston FL', 'Davie FL', 'Pembroke Pines FL', 'Miramar FL', 'Coral Springs FL', 'Boca Raton FL', 'Delray Beach FL', 'Boynton Beach FL', 'West Palm Beach FL', 'Jupiter FL', 'Wellington FL'],
  'tampa': ['Tampa FL', 'South Tampa FL', 'Hyde Park Tampa FL', 'Westchase FL', 'Brandon FL', 'Riverview FL', 'Lutz FL', 'Wesley Chapel FL', 'Carrollwood FL', 'St Petersburg FL', 'Clearwater FL', 'Largo FL', 'Palm Harbor FL', 'Dunedin FL', 'Safety Harbor FL', 'Sarasota FL', 'Bradenton FL', 'Lakeland FL', 'Plant City FL', 'New Port Richey FL'],
  'orlando': ['Orlando FL', 'Winter Park FL', 'Lake Mary FL', 'Altamonte Springs FL', 'Maitland FL', 'Longwood FL', 'Apopka FL', 'Windermere FL', 'Dr Phillips FL', 'Kissimmee FL', 'Celebration FL', 'Clermont FL', 'Sanford FL', 'Oviedo FL', 'Winter Garden FL', 'Lake Nona FL', 'Ocoee FL', 'St Cloud FL'],
  'atlanta': ['Atlanta GA', 'Buckhead GA', 'Midtown Atlanta GA', 'Virginia Highland GA', 'Inman Park GA', 'Decatur GA', 'Sandy Springs GA', 'Dunwoody GA', 'Brookhaven GA', 'Chamblee GA', 'Roswell GA', 'Alpharetta GA', 'Johns Creek GA', 'Milton GA', 'Marietta GA', 'Smyrna GA', 'Vinings GA', 'Kennesaw GA', 'Woodstock GA', 'Acworth GA', 'Duluth GA', 'Suwanee GA', 'Lawrenceville GA', 'Peachtree City GA', 'Newnan GA', 'Stockbridge GA', 'McDonough GA'],
  'boston': ['Boston MA', 'Back Bay MA', 'Beacon Hill MA', 'South End Boston MA', 'Seaport Boston MA', 'Cambridge MA', 'Somerville MA', 'Brookline MA', 'Newton MA', 'Wellesley MA', 'Needham MA', 'Dedham MA', 'Quincy MA', 'Braintree MA', 'Milton MA', 'Waltham MA', 'Watertown MA', 'Belmont MA', 'Arlington MA', 'Lexington MA', 'Burlington MA', 'Woburn MA', 'Winchester MA', 'Medford MA', 'Malden MA', 'Melrose MA', 'Peabody MA', 'Danvers MA', 'Andover MA', 'Natick MA', 'Framingham MA', 'Norwood MA', 'Canton MA', 'Hingham MA', 'Weymouth MA'],
  'philadelphia': ['Philadelphia PA', 'Center City Philadelphia PA', 'Rittenhouse Square PA', 'Old City Philadelphia PA', 'Fishtown PA', 'Northern Liberties PA', 'Manayunk PA', 'Chestnut Hill PA', 'Bala Cynwyd PA', 'Ardmore PA', 'Bryn Mawr PA', 'Villanova PA', 'Wayne PA', 'King of Prussia PA', 'Conshohocken PA', 'Plymouth Meeting PA', 'Norristown PA', 'Doylestown PA', 'Newtown PA', 'Bensalem PA', 'Langhorne PA', 'Media PA', 'Springfield PA', 'Upper Darby PA', 'Cherry Hill NJ', 'Marlton NJ', 'Voorhees NJ', 'Haddonfield NJ', 'Moorestown NJ'],
  'las vegas': ['Las Vegas NV', 'Summerlin NV', 'Henderson NV', 'North Las Vegas NV', 'Green Valley NV', 'Enterprise NV', 'Spring Valley NV', 'Paradise NV', 'Anthem NV', 'Southern Highlands NV', 'Centennial Hills NV', 'Boulder City NV', 'Seven Hills NV'],
  'minneapolis': ['Minneapolis MN', 'Uptown Minneapolis MN', 'North Loop MN', 'Saint Paul MN', 'Edina MN', 'Bloomington MN', 'Minnetonka MN', 'Eden Prairie MN', 'Plymouth MN', 'Maple Grove MN', 'Wayzata MN', 'St Louis Park MN', 'Golden Valley MN', 'Roseville MN', 'Woodbury MN', 'Eagan MN', 'Burnsville MN', 'Apple Valley MN', 'Lakeville MN', 'Chanhassen MN', 'Chaska MN', 'Brooklyn Park MN', 'Coon Rapids MN', 'Blaine MN'],
  'detroit': ['Detroit MI', 'Birmingham MI', 'Royal Oak MI', 'Ferndale MI', 'Bloomfield Hills MI', 'West Bloomfield MI', 'Troy MI', 'Rochester Hills MI', 'Sterling Heights MI', 'Warren MI', 'Novi MI', 'Northville MI', 'Plymouth MI', 'Livonia MI', 'Farmington Hills MI', 'Southfield MI', 'Dearborn MI', 'Ann Arbor MI', 'Canton MI', 'Westland MI', 'Grosse Pointe MI', 'Clarkston MI', 'Auburn Hills MI', 'Shelby Township MI', 'Macomb MI'],
  'charlotte': ['Charlotte NC', 'South End Charlotte NC', 'Ballantyne NC', 'SouthPark NC', 'Dilworth NC', 'Myers Park NC', 'Huntersville NC', 'Cornelius NC', 'Davidson NC', 'Mooresville NC', 'Concord NC', 'Kannapolis NC', 'Matthews NC', 'Mint Hill NC', 'Indian Trail NC', 'Waxhaw NC', 'Monroe NC', 'Gastonia NC', 'Belmont NC', 'Pineville NC', 'Fort Mill SC', 'Rock Hill SC', 'Tega Cay SC'],
  'raleigh': ['Raleigh NC', 'North Hills Raleigh NC', 'Cary NC', 'Apex NC', 'Morrisville NC', 'Holly Springs NC', 'Fuquay-Varina NC', 'Wake Forest NC', 'Durham NC', 'Chapel Hill NC', 'Hillsborough NC', 'Garner NC', 'Clayton NC', 'Knightdale NC', 'Wendell NC', 'Zebulon NC', 'Pittsboro NC'],
  'nashville': ['Nashville TN', 'Green Hills TN', 'Belle Meade TN', 'East Nashville TN', 'The Gulch TN', 'Germantown Nashville TN', 'Brentwood TN', 'Franklin TN', 'Cool Springs TN', 'Nolensville TN', 'Spring Hill TN', 'Murfreesboro TN', 'Smyrna TN', 'Hendersonville TN', 'Gallatin TN', 'Mount Juliet TN', 'Lebanon TN', 'Clarksville TN'],
  'baltimore': ['Baltimore MD', 'Fells Point MD', 'Canton Baltimore MD', 'Federal Hill MD', 'Mount Vernon Baltimore MD', 'Towson MD', 'Lutherville MD', 'Timonium MD', 'Cockeysville MD', 'Hunt Valley MD', 'Owings Mills MD', 'Pikesville MD', 'Catonsville MD', 'Ellicott City MD', 'Columbia MD', 'Severna Park MD', 'Annapolis MD', 'Glen Burnie MD', 'Bel Air MD', 'Westminster MD', 'Dundalk MD'],
  'washington dc': ['Washington DC', 'Georgetown DC', 'Dupont Circle DC', 'Logan Circle DC', 'Capitol Hill DC', 'Navy Yard DC', 'Bethesda MD', 'Chevy Chase MD', 'Rockville MD', 'Potomac MD', 'Gaithersburg MD', 'Silver Spring MD', 'Kensington MD', 'College Park MD', 'Hyattsville MD', 'Arlington VA', 'Alexandria VA', 'Falls Church VA', 'McLean VA', 'Vienna VA', 'Tysons VA', 'Reston VA', 'Herndon VA', 'Ashburn VA', 'Sterling VA', 'Leesburg VA', 'Fairfax VA', 'Centreville VA', 'Woodbridge VA', 'Annandale VA', 'Springfield VA', 'Burke VA', 'Clarendon VA'],

  'san jose': ['San Jose CA', 'Downtown San Jose CA', 'Willow Glen CA', 'Almaden Valley CA', 'Evergreen San Jose CA', 'Berryessa CA', 'Santana Row CA', 'Santa Clara CA', 'Sunnyvale CA', 'Cupertino CA', 'Campbell CA', 'Los Gatos CA', 'Saratoga CA', 'Milpitas CA', 'Mountain View CA', 'Palo Alto CA', 'Morgan Hill CA', 'Gilroy CA', 'Fremont CA', 'Newark CA', 'Union City CA'],
  'inland empire': ['Riverside CA', 'San Bernardino CA', 'Ontario CA', 'Rancho Cucamonga CA', 'Fontana CA', 'Corona CA', 'Moreno Valley CA', 'Temecula CA', 'Murrieta CA', 'Redlands CA', 'Chino CA', 'Chino Hills CA', 'Upland CA', 'Rialto CA', 'Hemet CA', 'Menifee CA', 'Eastvale CA', 'Jurupa Valley CA', 'Colton CA', 'Yucaipa CA'],
  'fresno': ['Fresno CA', 'Downtown Fresno CA', 'North Fresno CA', 'Clovis CA', 'Madera CA', 'Selma CA', 'Reedley CA', 'Sanger CA', 'Fowler CA', 'Kingsburg CA', 'Kerman CA', 'Visalia CA', 'Hanford CA', 'Tulare CA'],
  'bakersfield': ['Bakersfield CA', 'Downtown Bakersfield CA', 'Northwest Bakersfield CA', 'Delano CA', 'Shafter CA', 'Wasco CA', 'Taft CA', 'Tehachapi CA', 'Arvin CA', 'McFarland CA', 'Ridgecrest CA'],
  'kansas city': ['Kansas City MO', 'Downtown Kansas City MO', 'Brookside MO', 'Waldo MO', 'Lees Summit MO', 'Independence MO', 'Liberty MO', 'Blue Springs MO', 'Gladstone MO', 'Raytown MO', 'Grandview MO', 'North Kansas City MO', 'Overland Park KS', 'Olathe KS', 'Shawnee KS', 'Lenexa KS', 'Leawood KS', 'Prairie Village KS', 'Mission KS'],
  'indianapolis': ['Indianapolis IN', 'Downtown Indianapolis IN', 'Broad Ripple IN', 'Carmel IN', 'Fishers IN', 'Noblesville IN', 'Westfield IN', 'Zionsville IN', 'Greenwood IN', 'Avon IN', 'Plainfield IN', 'Brownsburg IN', 'Fortville IN', 'Lawrence IN', 'Speedway IN', 'Beech Grove IN'],
  'columbus': ['Columbus OH', 'Downtown Columbus OH', 'Short North OH', 'German Village OH', 'Dublin OH', 'Westerville OH', 'Worthington OH', 'Hilliard OH', 'Upper Arlington OH', 'Gahanna OH', 'New Albany OH', 'Powell OH', 'Grove City OH', 'Reynoldsburg OH', 'Pickerington OH', 'Delaware OH'],
  'milwaukee': ['Milwaukee WI', 'Downtown Milwaukee WI', 'Third Ward WI', 'Bay View WI', 'Wauwatosa WI', 'Brookfield WI', 'Waukesha WI', 'New Berlin WI', 'Greenfield WI', 'Oak Creek WI', 'Franklin WI', 'Mequon WI', 'Glendale WI', 'Shorewood WI', 'Whitefish Bay WI', 'Menomonee Falls WI'],
  'salt lake city': ['Salt Lake City UT', 'Downtown Salt Lake City UT', 'Sugar House UT', 'Millcreek UT', 'Holladay UT', 'Murray UT', 'Sandy UT', 'Draper UT', 'South Jordan UT', 'West Jordan UT', 'Riverton UT', 'Herriman UT', 'Bountiful UT', 'Layton UT', 'Ogden UT', 'Park City UT', 'Lehi UT', 'American Fork UT', 'Provo UT', 'Orem UT'],
  'omaha': ['Omaha NE', 'Downtown Omaha NE', 'Dundee NE', 'Benson NE', 'Aksarben NE', 'Papillion NE', 'La Vista NE', 'Bellevue NE', 'Elkhorn NE', 'Gretna NE', 'Ralston NE', 'Council Bluffs IA'],
  // Regions and provinces kept as they were.
  'virginia': ['Virginia Beach VA', 'Norfolk VA', 'Chesapeake VA', 'Richmond VA', 'Arlington VA', 'Newport News VA', 'Alexandria VA', 'Hampton VA', 'Roanoke VA', 'Suffolk VA', 'Portsmouth VA', 'Lynchburg VA', 'Harrisonburg VA', 'Charlottesville VA', 'Fredericksburg VA'],
  'northern virginia': ['Arlington VA', 'Alexandria VA', 'Fairfax VA', 'Reston VA', 'Herndon VA', 'Sterling VA', 'Ashburn VA', 'Leesburg VA', 'Manassas VA', 'Woodbridge VA'],
  'hampton roads': ['Virginia Beach VA', 'Norfolk VA', 'Chesapeake VA', 'Hampton VA', 'Newport News VA', 'Portsmouth VA', 'Suffolk VA', 'Poquoson VA', 'Williamsburg VA', 'York County VA'],
  'ontario': ['Toronto', 'Ottawa', 'Mississauga', 'Brampton', 'Hamilton', 'London', 'Markham', 'Vaughan', 'Kitchener', 'Windsor', 'Richmond Hill', 'Burlington', 'Oakville', 'Oshawa', 'Barrie', 'Guelph', 'Sudbury', 'Kingston', 'Thunder Bay', 'Waterloo', 'St. Catharines', 'Cambridge', 'Whitby', 'Ajax', 'Pickering', 'Brantford', 'Newmarket', 'Peterborough'],
}

// US states + Canadian provinces → comprehensive city lists for state-level scraping
export const STATE_MAP: Record<string, string[]> = {
  // US States
  'alabama': ['Birmingham', 'Montgomery', 'Huntsville', 'Mobile', 'Tuscaloosa', 'Hoover', 'Dothan', 'Auburn', 'Decatur', 'Madison', 'Florence', 'Vestavia Hills', 'Prattville', 'Phenix City', 'Gadsden', 'Alabaster', 'Bessemer', 'Enterprise', 'Opelika', 'Northport', 'Homewood', 'Anniston', 'Athens', 'Daphne', 'Pelham', 'Oxford', 'Albertville', 'Trussville', 'Selma', 'Talladega', 'Troy', 'Jasper', 'Cullman', 'Muscle Shoals', 'Scottsboro', 'Fairhope', 'Ozark', 'Prichard', 'Hueytown'],
  'al': ['Birmingham', 'Montgomery', 'Huntsville', 'Mobile', 'Tuscaloosa', 'Hoover', 'Dothan', 'Auburn', 'Decatur', 'Madison', 'Florence', 'Vestavia Hills', 'Prattville', 'Phenix City', 'Gadsden', 'Alabaster', 'Bessemer', 'Enterprise', 'Opelika', 'Northport'],

  'alaska': ['Anchorage', 'Fairbanks', 'Juneau', 'Sitka', 'Ketchikan', 'Wasilla', 'Kenai', 'Kodiak', 'Bethel', 'Palmer', 'Homer', 'Unalaska', 'Barrow', 'Soldotna', 'Valdez', 'Nome', 'Kotzebue', 'Seward', 'Wrangell', 'Petersburg'],
  'ak': ['Anchorage', 'Fairbanks', 'Juneau', 'Sitka', 'Ketchikan', 'Wasilla', 'Kenai', 'Kodiak', 'Bethel', 'Palmer'],

  'arizona': ['Phoenix', 'Tucson', 'Mesa', 'Chandler', 'Scottsdale', 'Gilbert', 'Glendale', 'Tempe', 'Peoria', 'Surprise', 'Yuma', 'Avondale', 'Goodyear', 'Flagstaff', 'Casa Grande', 'Lake Havasu City', 'Maricopa', 'Sierra Vista', 'Oro Valley', 'Prescott', 'Buckeye', 'Fountain Hills', 'Prescott Valley', 'Apache Junction', 'El Mirage', 'Queen Creek', 'Marana', 'Florence', 'Kingman', 'Sahuarita', 'Bullhead City', 'Chino Valley', 'Douglas', 'Show Low', 'Safford', 'Coolidge', 'Globe', 'Nogales', 'Camp Verde'],
  'az': ['Phoenix', 'Tucson', 'Mesa', 'Chandler', 'Scottsdale', 'Gilbert', 'Glendale', 'Tempe', 'Peoria', 'Surprise', 'Yuma', 'Avondale', 'Goodyear', 'Flagstaff', 'Casa Grande', 'Lake Havasu City', 'Maricopa', 'Sierra Vista', 'Prescott', 'Buckeye'],

  'arkansas': ['Little Rock', 'Fort Smith', 'Fayetteville', 'Springdale', 'Jonesboro', 'North Little Rock', 'Conway', 'Rogers', 'Pine Bluff', 'Bentonville', 'Hot Springs', 'Benton', 'Texarkana', 'Sherwood', 'Jacksonville', 'Russellville', 'Bella Vista', 'West Memphis', 'Paragould', 'Cabot', 'Searcy', 'Van Buren', 'El Dorado', 'Maumelle', 'Blytheville', 'Bryant', 'Forrest City', 'Harrison', 'Mountain Home', 'Siloam Springs'],
  'ar': ['Little Rock', 'Fort Smith', 'Fayetteville', 'Springdale', 'Jonesboro', 'North Little Rock', 'Conway', 'Rogers', 'Pine Bluff', 'Bentonville'],

  'california': ['Los Angeles', 'San Diego', 'San Jose', 'San Francisco', 'Fresno', 'Sacramento', 'Long Beach', 'Oakland', 'Bakersfield', 'Anaheim', 'Santa Ana', 'Riverside', 'Stockton', 'Irvine', 'Chula Vista', 'Fremont', 'San Bernardino', 'Modesto', 'Fontana', 'Moreno Valley', 'Glendale', 'Huntington Beach', 'Santa Clarita', 'Garden Grove', 'Oceanside', 'Rancho Cucamonga', 'Ontario', 'Lancaster', 'Elk Grove', 'Palmdale', 'Salinas', 'Hayward', 'Sunnyvale', 'Pomona', 'Escondido', 'Torrance', 'Pasadena', 'Roseville', 'Fullerton', 'Visalia', 'Concord', 'Thousand Oaks', 'Simi Valley', 'Murrieta', 'Santa Rosa', 'Santa Clara', 'Berkeley', 'Clovis', 'Corona', 'Vallejo', 'Victorville', 'El Monte', 'Downey', 'Costa Mesa', 'Inglewood', 'Daly City', 'West Covina', 'Norwalk', 'Burbank'],
  'ca': ['Los Angeles', 'San Diego', 'San Jose', 'San Francisco', 'Fresno', 'Sacramento', 'Long Beach', 'Oakland', 'Bakersfield', 'Anaheim', 'Santa Ana', 'Riverside', 'Stockton', 'Irvine', 'Chula Vista', 'Fremont', 'San Bernardino', 'Modesto', 'Fontana', 'Moreno Valley'],

  'colorado': ['Denver', 'Colorado Springs', 'Aurora', 'Fort Collins', 'Lakewood', 'Thornton', 'Arvada', 'Westminster', 'Pueblo', 'Boulder', 'Centennial', 'Highlands Ranch', 'Castle Rock', 'Greeley', 'Longmont', 'Loveland', 'Broomfield', 'Parker', 'Commerce City', 'Northglenn', 'Brighton', 'Englewood', 'Wheat Ridge', 'Littleton', 'Grand Junction', 'Durango', 'Montrose', 'Steamboat Springs', 'Johnstown', 'Erie', 'Windsor', 'Frederick', 'Dacono', 'Pueblo West', 'Clifton', 'Sterling', 'Canon City'],
  'co': ['Denver', 'Colorado Springs', 'Aurora', 'Fort Collins', 'Lakewood', 'Thornton', 'Arvada', 'Westminster', 'Pueblo', 'Boulder', 'Centennial', 'Castle Rock', 'Greeley', 'Longmont', 'Loveland', 'Broomfield'],

  'connecticut': ['Bridgeport', 'New Haven', 'Stamford', 'Hartford', 'Waterbury', 'Norwalk', 'Danbury', 'New Britain', 'Greenwich', 'Meriden', 'Bristol', 'West Hartford', 'Milford', 'Stratford', 'East Hartford', 'West Haven', 'Middletown', 'Shelton', 'Torrington', 'Norwich', 'Fairfield', 'Hamden', 'Enfield', 'Southington', 'New Milford', 'Groton', 'Trumbull', 'Wallingford', 'Glastonbury', 'Cheshire', 'Naugatuck', 'Monroe', 'Newington', 'Manchester', 'Ansonia', 'Wethersfield'],
  'ct': ['Bridgeport', 'New Haven', 'Stamford', 'Hartford', 'Waterbury', 'Norwalk', 'Danbury', 'New Britain', 'Greenwich', 'Meriden', 'Bristol', 'West Hartford'],

  'delaware': ['Wilmington', 'Dover', 'Newark', 'Middletown', 'Smyrna', 'Milford', 'Seaford', 'Georgetown', 'Elsmere', 'New Castle', 'Millsboro', 'Laurel', 'Harrington', 'Camden', 'Lewes', 'Milton', 'Selbyville', 'Bridgeville', 'Townsend'],
  'de': ['Wilmington', 'Dover', 'Newark', 'Middletown', 'Smyrna', 'Milford', 'Seaford', 'Georgetown'],

  'florida': ['Jacksonville', 'Miami', 'Tampa', 'Orlando', 'St. Petersburg', 'Hialeah', 'Tallahassee', 'Fort Lauderdale', 'Port St. Lucie', 'Cape Coral', 'Pembroke Pines', 'Hollywood', 'Miramar', 'Gainesville', 'Coral Springs', 'Clearwater', 'Palm Bay', 'Pompano Beach', 'West Palm Beach', 'Lakeland', 'Davie', 'Miami Gardens', 'Sunrise', 'Plantation', 'Boca Raton', 'Deltona', 'Largo', 'Palm Coast', 'Deerfield Beach', 'Melbourne', 'Boynton Beach', 'Lauderhill', 'Kissimmee', 'Fort Myers', 'Daytona Beach', 'North Port', 'Jupiter', 'Wellington', 'Ocala', 'Pensacola', 'Sarasota', 'Bonita Springs', 'Bradenton', 'St. Cloud', 'Sanford', 'Margate', 'Coconut Creek', 'Tamarac', 'Punta Gorda', 'Delray Beach', 'Coral Springs', 'Port Orange', 'Altamonte Springs', 'Clermont'],
  'fl': ['Jacksonville', 'Miami', 'Tampa', 'Orlando', 'St. Petersburg', 'Hialeah', 'Tallahassee', 'Fort Lauderdale', 'Port St. Lucie', 'Cape Coral', 'Pembroke Pines', 'Hollywood', 'Miramar', 'Gainesville', 'Coral Springs', 'Clearwater', 'Palm Bay', 'West Palm Beach', 'Lakeland', 'Boca Raton'],

  'georgia': ['Atlanta', 'Columbus', 'Augusta', 'Macon', 'Savannah', 'Athens', 'Sandy Springs', 'Roswell', 'South Fulton', 'Johns Creek', 'Albany', 'Warner Robins', 'Alpharetta', 'Marietta', 'Smyrna', 'Valdosta', 'Brookhaven', 'Dunwoody', 'Peachtree City', 'Gainesville', 'East Point', 'Hinesville', 'Rome', 'Fayetteville', 'Kennesaw', 'Woodstock', 'Canton', 'Douglasville', 'Newnan', 'Dalton', 'Lawrenceville', 'Carrollton', 'LaGrange', 'Griffin', 'Thomasville', 'Statesboro', 'Suwanee', 'Powder Springs', 'Milton', 'Acworth', 'Sugar Hill', 'Cumming', 'Buford', 'Cartersville', 'Milledgeville', 'Dublin', 'Brunswick', 'Tifton'],
  'ga': ['Atlanta', 'Columbus', 'Augusta', 'Macon', 'Savannah', 'Athens', 'Sandy Springs', 'Roswell', 'Marietta', 'Smyrna', 'Valdosta', 'Alpharetta', 'Dunwoody', 'Gainesville', 'Kennesaw', 'Lawrenceville', 'Douglasville', 'Newnan'],

  'hawaii': ['Honolulu', 'Hilo', 'Kailua', 'Kapolei', 'Kaneohe', 'Pearl City', 'Waipahu', 'Aiea', 'Mililani', 'Kahului', 'Ewa Beach', 'Kihei', 'Makakilo', 'Wahiawa', 'Schofield Barracks', 'Nanakuli', 'Lahaina', 'Kailua-Kona', 'Wailuku', 'Kapaa'],
  'hi': ['Honolulu', 'Hilo', 'Kailua', 'Kapolei', 'Kaneohe', 'Pearl City', 'Waipahu', 'Mililani', 'Kahului', 'Ewa Beach'],

  'idaho': ['Boise', 'Meridian', 'Nampa', 'Idaho Falls', 'Pocatello', 'Caldwell', 'Coeur d\'Alene', 'Twin Falls', 'Post Falls', 'Lewiston', 'Rexburg', 'Eagle', 'Moscow', 'Ammon', 'Chubbuck', 'Mountain Home', 'Garden City', 'Hayden', 'Blackfoot', 'Burley', 'Jerome', 'Kuna', 'Sandpoint', 'Star', 'Middleton'],
  'id': ['Boise', 'Meridian', 'Nampa', 'Idaho Falls', 'Pocatello', 'Caldwell', 'Coeur d\'Alene', 'Twin Falls', 'Post Falls', 'Lewiston'],

  'illinois': ['Chicago', 'Aurora', 'Joliet', 'Naperville', 'Rockford', 'Springfield', 'Elgin', 'Peoria', 'Champaign', 'Waukegan', 'Cicero', 'Bloomington', 'Decatur', 'Evanston', 'Des Plaines', 'Schaumburg', 'Bolingbrook', 'Palatine', 'Skokie', 'Orland Park', 'Berwyn', 'Mount Prospect', 'Oak Lawn', 'Downers Grove', 'Normal', 'Tinley Park', 'Moline', 'Wheaton', 'Elmhurst', 'Gurnee', 'Carol Stream', 'Oak Park', 'Woodridge', 'Lombard', 'Galesburg', 'Quincy', 'Calumet City', 'Hoffman Estates', 'Romeoville', 'Plainfield', 'Belleville', 'Round Lake Beach', 'Bartlett', 'Streamwood', 'Carpentersville'],
  'il': ['Chicago', 'Aurora', 'Joliet', 'Naperville', 'Rockford', 'Springfield', 'Elgin', 'Peoria', 'Champaign', 'Waukegan', 'Bloomington', 'Decatur', 'Evanston', 'Schaumburg', 'Bolingbrook'],

  'indiana': ['Indianapolis', 'Fort Wayne', 'Evansville', 'South Bend', 'Carmel', 'Fishers', 'Bloomington', 'Hammond', 'Gary', 'Lafayette', 'Muncie', 'Terre Haute', 'Kokomo', 'Anderson', 'Noblesville', 'Greenwood', 'Elkhart', 'Mishawaka', 'Lawrence', 'Jeffersonville', 'Columbus', 'Portage', 'New Albany', 'Richmond', 'Munster', 'Westfield', 'Valparaiso', 'Michigan City', 'Merrillville', 'Avon', 'Plainfield', 'Schererville', 'Zionsville', 'Goshen', 'Logansport', 'Marion', 'Bedford', 'Vincennes'],
  'in': ['Indianapolis', 'Fort Wayne', 'Evansville', 'South Bend', 'Carmel', 'Fishers', 'Bloomington', 'Hammond', 'Gary', 'Lafayette', 'Muncie', 'Terre Haute', 'Kokomo', 'Anderson', 'Noblesville'],

  'iowa': ['Des Moines', 'Cedar Rapids', 'Davenport', 'Sioux City', 'Iowa City', 'Ankeny', 'Waterloo', 'West Des Moines', 'Ames', 'Council Bluffs', 'Dubuque', 'Urbandale', 'Johnston', 'Waukee', 'Marion', 'Cedar Falls', 'Bettendorf', 'Mason City', 'Marshalltown', 'Ottumwa', 'Clinton', 'Fort Dodge', 'Burlington', 'Coralville', 'North Liberty', 'Altoona', 'Clive', 'Muscatine', 'Grinnell', 'Spencer'],
  'ia': ['Des Moines', 'Cedar Rapids', 'Davenport', 'Sioux City', 'Iowa City', 'Ankeny', 'Waterloo', 'West Des Moines', 'Ames', 'Council Bluffs'],

  'kansas': ['Wichita', 'Overland Park', 'Kansas City', 'Topeka', 'Olathe', 'Lawrence', 'Shawnee', 'Manhattan', 'Lenexa', 'Salina', 'Hutchinson', 'Leavenworth', 'Leawood', 'Dodge City', 'Garden City', 'Emporia', 'Derby', 'Liberal', 'Gardner', 'Great Bend', 'Hays', 'Prairie Village', 'Junction City', 'Newton', 'Pittsburg', 'Parsons', 'Coffeyville', 'Atchison', 'Ottawa', 'Winfield'],
  'ks': ['Wichita', 'Overland Park', 'Kansas City', 'Topeka', 'Olathe', 'Lawrence', 'Shawnee', 'Manhattan', 'Lenexa', 'Salina'],

  'kentucky': ['Louisville', 'Lexington', 'Bowling Green', 'Owensboro', 'Covington', 'Hopkinsville', 'Frankfort', 'Nicholasville', 'Florence', 'Georgetown', 'Henderson', 'Richmond', 'Elizabethtown', 'Jeffersontown', 'Madisonville', 'Paducah', 'Radcliff', 'Ashland', 'Winchester', 'Shelbyville', 'Burlington', 'Danville', 'Erlanger', 'Campbellsville', 'Berea', 'Murray', 'Somerset', 'Glasgow', 'London', 'Corbin', 'Lawrenceburg'],
  'ky': ['Louisville', 'Lexington', 'Bowling Green', 'Owensboro', 'Covington', 'Hopkinsville', 'Frankfort', 'Nicholasville', 'Florence', 'Georgetown'],

  'louisiana': ['New Orleans', 'Baton Rouge', 'Shreveport', 'Metairie', 'Lafayette', 'Lake Charles', 'Kenner', 'Bossier City', 'Monroe', 'Alexandria', 'Prairieville', 'Marrero', 'Hammond', 'New Iberia', 'Central', 'Laplace', 'Mandeville', 'Ruston', 'Natchitoches', 'Slidell', 'Sulphur', 'Houma', 'Zachary', 'Thibodaux', 'Morgan City', 'Covington', 'Bastrop', 'Opelousas', 'Crowley', 'Gretna'],
  'la': ['New Orleans', 'Baton Rouge', 'Shreveport', 'Metairie', 'Lafayette', 'Lake Charles', 'Kenner', 'Bossier City', 'Monroe', 'Alexandria'],

  'maine': ['Portland', 'Lewiston', 'Bangor', 'South Portland', 'Auburn', 'Biddeford', 'Sanford', 'Brunswick', 'Augusta', 'Saco', 'Westbrook', 'Waterville', 'Presque Isle', 'Brewer', 'Bath', 'Caribou', 'Ellsworth', 'Old Town', 'Rockland', 'Belfast'],
  'me': ['Portland', 'Lewiston', 'Bangor', 'South Portland', 'Auburn', 'Biddeford', 'Sanford', 'Brunswick', 'Augusta', 'Saco'],

  'maryland': ['Baltimore', 'Columbia', 'Germantown', 'Silver Spring', 'Waldorf', 'Glen Burnie', 'Ellicott City', 'Dundalk', 'Rockville', 'Bethesda', 'Gaithersburg', 'Frederick', 'Towson', 'Bowie', 'Annapolis', 'College Park', 'Laurel', 'Greenbelt', 'Hagerstown', 'Catonsville', 'Hyattsville', 'Westminster', 'Salisbury', 'Potomac', 'Severn', 'Odenton', 'Edgewood', 'Pikesville', 'Owings Mills', 'Essex', 'Perry Hall', 'Randallstown', 'Aspen Hill', 'Crofton', 'Clinton'],
  'md': ['Baltimore', 'Columbia', 'Germantown', 'Silver Spring', 'Waldorf', 'Glen Burnie', 'Ellicott City', 'Rockville', 'Bethesda', 'Gaithersburg', 'Frederick', 'Towson', 'Bowie', 'Annapolis'],

  'massachusetts': ['Boston', 'Worcester', 'Springfield', 'Cambridge', 'Lowell', 'Brockton', 'New Bedford', 'Fall River', 'Lynn', 'Quincy', 'Newton', 'Somerville', 'Framingham', 'Haverhill', 'Waltham', 'Malden', 'Brookline', 'Plymouth', 'Medford', 'Taunton', 'Chicopee', 'Weymouth', 'Revere', 'Peabody', 'Methuen', 'Barnstable', 'Pittsfield', 'Attleboro', 'Fitchburg', 'Holyoke', 'Everett', 'Westfield', 'Lawrence', 'Northampton', 'Leominster', 'Billerica', 'Salem', 'Woburn', 'Chelmsford', 'Braintree'],
  'ma': ['Boston', 'Worcester', 'Springfield', 'Cambridge', 'Lowell', 'Brockton', 'New Bedford', 'Fall River', 'Lynn', 'Quincy', 'Newton', 'Somerville', 'Framingham', 'Haverhill', 'Waltham', 'Malden', 'Brookline', 'Plymouth'],

  'michigan': ['Detroit', 'Grand Rapids', 'Warren', 'Sterling Heights', 'Lansing', 'Ann Arbor', 'Flint', 'Dearborn', 'Livonia', 'Westland', 'Troy', 'Farmington Hills', 'Kalamazoo', 'Wyoming', 'Southfield', 'Rochester Hills', 'Taylor', 'Pontiac', 'St. Clair Shores', 'Royal Oak', 'Dearborn Heights', 'Novi', 'Waterford', 'Saginaw', 'Lincoln Park', 'Clinton Township', 'Canton', 'Shelby Township', 'Redford', 'Macomb', 'Muskegon', 'Jackson', 'Traverse City', 'Bay City', 'Midland', 'Battle Creek', 'Portage', 'East Lansing'],
  'mi': ['Detroit', 'Grand Rapids', 'Warren', 'Sterling Heights', 'Lansing', 'Ann Arbor', 'Flint', 'Dearborn', 'Livonia', 'Westland', 'Troy', 'Farmington Hills', 'Kalamazoo', 'Southfield'],

  'minnesota': ['Minneapolis', 'Saint Paul', 'Rochester', 'Bloomington', 'Duluth', 'Brooklyn Park', 'Plymouth', 'Maple Grove', 'Woodbury', 'St. Cloud', 'Eagan', 'Eden Prairie', 'Coon Rapids', 'Burnsville', 'Blaine', 'Lakeville', 'Minnetonka', 'Apple Valley', 'Edina', 'St. Louis Park', 'Mankato', 'Moorhead', 'Shakopee', 'Maplewood', 'Cottage Grove', 'Richfield', 'Roseville', 'Fridley', 'Brooklyn Center', 'Inver Grove Heights', 'Shoreview', 'Chaska', 'Prior Lake', 'Elk River', 'Andover', 'Champlin', 'Oakdale', 'White Bear Lake'],
  'mn': ['Minneapolis', 'Saint Paul', 'Rochester', 'Bloomington', 'Duluth', 'Brooklyn Park', 'Plymouth', 'Maple Grove', 'Woodbury', 'St. Cloud', 'Eagan', 'Eden Prairie', 'Burnsville', 'Blaine', 'Lakeville'],

  'mississippi': ['Jackson', 'Gulfport', 'Southaven', 'Hattiesburg', 'Biloxi', 'Olive Branch', 'Tupelo', 'Meridian', 'Greenville', 'Horn Lake', 'Pearl', 'Madison', 'Clinton', 'Ridgeland', 'Starkville', 'Columbus', 'Vicksburg', 'Pascagoula', 'Brandon', 'Oxford', 'Laurel', 'Natchez', 'Hernando', 'Long Beach', 'Gautier', 'Corinth', 'D\'Iberville', 'Flowood', 'Canton', 'Grenada'],
  'ms': ['Jackson', 'Gulfport', 'Southaven', 'Hattiesburg', 'Biloxi', 'Olive Branch', 'Tupelo', 'Meridian', 'Greenville', 'Horn Lake'],

  'missouri': ['Kansas City', 'St. Louis', 'Springfield', 'Columbia', 'Independence', 'Lee\'s Summit', 'O\'Fallon', 'St. Joseph', 'St. Charles', 'Blue Springs', 'Joplin', 'Chesterfield', 'Jefferson City', 'Cape Girardeau', 'Florissant', 'Wentzville', 'St. Peters', 'Ballwin', 'Kirkwood', 'Maryland Heights', 'Hazelwood', 'Raytown', 'Ferguson', 'Wildwood', 'Liberty', 'University City', 'Clayton', 'Creve Coeur', 'Bridgeton', 'Poplar Bluff', 'Sedalia', 'Rolla'],
  'mo': ['Kansas City', 'St. Louis', 'Springfield', 'Columbia', 'Independence', 'Lee\'s Summit', 'O\'Fallon', 'St. Joseph', 'St. Charles', 'Blue Springs', 'Joplin', 'Chesterfield', 'Jefferson City'],

  'montana': ['Billings', 'Missoula', 'Great Falls', 'Bozeman', 'Butte', 'Helena', 'Kalispell', 'Havre', 'Anaconda', 'Miles City', 'Belgrade', 'Livingston', 'Whitefish', 'Lewistown', 'Sidney', 'Laurel', 'Glendive', 'Cut Bank', 'Polson', 'Hamilton'],
  'mt': ['Billings', 'Missoula', 'Great Falls', 'Bozeman', 'Butte', 'Helena', 'Kalispell', 'Havre', 'Belgrade', 'Livingston'],

  'nebraska': ['Omaha', 'Lincoln', 'Bellevue', 'Grand Island', 'Kearney', 'Fremont', 'Hastings', 'Norfolk', 'Columbus', 'Papillion', 'La Vista', 'Scottsbluff', 'South Sioux City', 'North Platte', 'Beatrice', 'Lexington', 'Gering', 'Alliance', 'Ralston', 'Blair', 'York', 'Chadron', 'Seward', 'McCook'],
  'ne': ['Omaha', 'Lincoln', 'Bellevue', 'Grand Island', 'Kearney', 'Fremont', 'Hastings', 'Norfolk', 'Columbus', 'Papillion'],

  'nevada': ['Las Vegas', 'Henderson', 'Reno', 'North Las Vegas', 'Sparks', 'Carson City', 'Elko', 'Mesquite', 'Fallon', 'Fernley', 'Laughlin', 'Spring Creek', 'Boulder City', 'Winnemucca', 'Ely', 'Pahrump', 'Enterprise', 'Sunrise Manor', 'Whitney', 'Paradise'],
  'nv': ['Las Vegas', 'Henderson', 'Reno', 'North Las Vegas', 'Sparks', 'Carson City', 'Elko', 'Mesquite', 'Fallon', 'Pahrump'],

  'new hampshire': ['Manchester', 'Nashua', 'Concord', 'Dover', 'Rochester', 'Salem', 'Merrimack', 'Hudson', 'Derry', 'Londonderry', 'Exeter', 'Keene', 'Bedford', 'Portsmouth', 'Goffstown', 'Laconia', 'Hampton', 'Milford', 'Durham', 'Conway', 'Claremont', 'Lebanon', 'Berlin', 'Somersworth'],
  'nh': ['Manchester', 'Nashua', 'Concord', 'Dover', 'Rochester', 'Salem', 'Merrimack', 'Derry', 'Londonderry', 'Portsmouth'],

  'new jersey': ['Newark', 'Jersey City', 'Paterson', 'Elizabeth', 'Edison', 'Woodbridge', 'Lakewood', 'Toms River', 'Hamilton', 'Trenton', 'Clifton', 'Camden', 'Brick', 'Cherry Hill', 'Passaic', 'Middletown', 'Union City', 'Old Bridge', 'Gloucester Township', 'East Orange', 'Parsippany', 'Vineland', 'Union', 'New Brunswick', 'Piscataway', 'Wayne', 'Bayonne', 'Howell', 'Irvington', 'Long Branch', 'East Brunswick', 'Hackensack', 'North Bergen', 'Sayreville', 'Perth Amboy', 'West New York', 'Plainfield', 'Bloomfield', 'Kearny', 'Linden', 'Atlantic City', 'Fair Lawn', 'West Orange', 'Manalapan'],
  'nj': ['Newark', 'Jersey City', 'Paterson', 'Elizabeth', 'Edison', 'Woodbridge', 'Lakewood', 'Toms River', 'Hamilton', 'Trenton', 'Clifton', 'Camden', 'Brick', 'Cherry Hill', 'Middletown', 'Union City', 'Gloucester Township', 'East Orange'],

  'new mexico': ['Albuquerque', 'Las Cruces', 'Rio Rancho', 'Santa Fe', 'Roswell', 'Farmington', 'Clovis', 'Hobbs', 'Alamogordo', 'Carlsbad', 'Gallup', 'Sunland Park', 'Las Vegas', 'Los Lunas', 'Artesia', 'Lovington', 'Silver City', 'Deming', 'Anthony', 'Chaparral', 'Portales', 'Ruidoso', 'Aztec'],
  'nm': ['Albuquerque', 'Las Cruces', 'Rio Rancho', 'Santa Fe', 'Roswell', 'Farmington', 'Clovis', 'Hobbs', 'Alamogordo', 'Carlsbad'],

  'new york': ['New York City', 'Buffalo', 'Yonkers', 'Rochester', 'Syracuse', 'Albany', 'New Rochelle', 'Mount Vernon', 'Schenectady', 'Utica', 'White Plains', 'Hempstead', 'Troy', 'Niagara Falls', 'Binghamton', 'Freeport', 'Valley Stream', 'Levittown', 'Elmira', 'Amherst', 'Poughkeepsie', 'Huntington', 'North Hempstead', 'Babylon', 'Islip', 'Brookhaven', 'Ramapo', 'Greenburgh', 'Clarkstown', 'Colonie', 'Cheektowaga', 'Greece', 'West Seneca', 'Irondequoit', 'Ithaca', 'Middletown', 'Spring Valley', 'Newburgh', 'Jamestown', 'Saratoga Springs', 'Kingston', 'Brentwood', 'Ossining', 'Peekskill', 'Tonawanda', 'Lackawanna', 'Lindenhurst', 'Long Beach'],
  'ny': ['New York City', 'Buffalo', 'Yonkers', 'Rochester', 'Syracuse', 'Albany', 'New Rochelle', 'Mount Vernon', 'Schenectady', 'Utica', 'White Plains', 'Hempstead', 'Troy', 'Niagara Falls', 'Binghamton', 'Elmira', 'Poughkeepsie', 'Amherst', 'Saratoga Springs', 'Ithaca'],

  'north carolina': ['Charlotte', 'Raleigh', 'Greensboro', 'Durham', 'Winston-Salem', 'Fayetteville', 'Cary', 'Wilmington', 'High Point', 'Concord', 'Gastonia', 'Greenville', 'Asheville', 'Jacksonville', 'Chapel Hill', 'Huntersville', 'Rocky Mount', 'Burlington', 'Wilson', 'Kannapolis', 'Apex', 'Wake Forest', 'Goldsboro', 'Hickory', 'Indian Trail', 'Mooresville', 'Monroe', 'Sanford', 'Salisbury', 'New Bern', 'Statesville', 'Asheboro', 'Thomasville', 'Matthews', 'Cornelius', 'Garner', 'Clayton', 'Kernersville', 'Fuquay-Varina', 'Mint Hill'],
  'nc': ['Charlotte', 'Raleigh', 'Greensboro', 'Durham', 'Winston-Salem', 'Fayetteville', 'Cary', 'Wilmington', 'High Point', 'Concord', 'Gastonia', 'Greenville', 'Asheville', 'Jacksonville', 'Chapel Hill', 'Huntersville', 'Rocky Mount'],

  'north dakota': ['Fargo', 'Bismarck', 'Grand Forks', 'Minot', 'West Fargo', 'Williston', 'Dickinson', 'Mandan', 'Jamestown', 'Wahpeton', 'Devils Lake', 'Valley City', 'Grafton', 'Beulah', 'Rugby', 'Lisbon'],
  'nd': ['Fargo', 'Bismarck', 'Grand Forks', 'Minot', 'West Fargo', 'Williston', 'Dickinson', 'Mandan', 'Jamestown'],

  'ohio': ['Columbus', 'Cleveland', 'Cincinnati', 'Toledo', 'Akron', 'Dayton', 'Parma', 'Canton', 'Youngstown', 'Lorain', 'Hamilton', 'Springfield', 'Kettering', 'Elyria', 'Lakewood', 'Cuyahoga Falls', 'Euclid', 'Middletown', 'Mansfield', 'Newark', 'Mentor', 'Cleveland Heights', 'Beavercreek', 'Strongsville', 'Dublin', 'Fairfield', 'Lancaster', 'Marion', 'Westerville', 'Lima', 'Findlay', 'Fairborn', 'Warren', 'Brunswick', 'North Olmsted', 'Huber Heights', 'North Ridgeville', 'Green', 'Medina', 'Gahanna', 'Stow', 'Reynoldsburg', 'Hilliard', 'Upper Arlington', 'Brook Park'],
  'oh': ['Columbus', 'Cleveland', 'Cincinnati', 'Toledo', 'Akron', 'Dayton', 'Parma', 'Canton', 'Youngstown', 'Lorain', 'Hamilton', 'Springfield', 'Kettering', 'Elyria', 'Lakewood', 'Cuyahoga Falls', 'Euclid', 'Middletown'],

  'oklahoma': ['Oklahoma City', 'Tulsa', 'Norman', 'Broken Arrow', 'Lawton', 'Edmond', 'Moore', 'Midwest City', 'Stillwater', 'Enid', 'Muskogee', 'Bartlesville', 'Owasso', 'Shawnee', 'Yukon', 'Ardmore', 'Ponca City', 'Duncan', 'Del City', 'Bixby', 'Jenks', 'Sapulpa', 'Sand Springs', 'Claremore', 'Weatherford', 'Tahlequah', 'Guthrie', 'El Reno', 'McAlester', 'Altus', 'Ada', 'Durant', 'Bethany'],
  'ok': ['Oklahoma City', 'Tulsa', 'Norman', 'Broken Arrow', 'Lawton', 'Edmond', 'Moore', 'Midwest City', 'Stillwater', 'Enid', 'Muskogee', 'Bartlesville', 'Owasso', 'Shawnee'],

  'oregon': ['Portland', 'Salem', 'Eugene', 'Gresham', 'Hillsboro', 'Beaverton', 'Bend', 'Medford', 'Springfield', 'Corvallis', 'Albany', 'Tigard', 'Lake Oswego', 'Keizer', 'Grants Pass', 'Oregon City', 'McMinnville', 'Redmond', 'Tualatin', 'Ashland', 'Wilsonville', 'Sherwood', 'Happy Valley', 'Troutdale', 'Roseburg', 'Forest Grove', 'Central Point', 'Coos Bay', 'Klamath Falls', 'Newberg', 'Aloha'],
  'or': ['Portland', 'Salem', 'Eugene', 'Gresham', 'Hillsboro', 'Beaverton', 'Bend', 'Medford', 'Springfield', 'Corvallis', 'Albany', 'Tigard', 'Lake Oswego', 'Grants Pass'],

  'pennsylvania': ['Philadelphia', 'Pittsburgh', 'Allentown', 'Erie', 'Reading', 'Scranton', 'Bethlehem', 'Lancaster', 'Harrisburg', 'Altoona', 'York', 'Wilkes-Barre', 'Chester', 'Easton', 'Lebanon', 'Abington', 'Bensalem', 'Lower Merion', 'Haverford', 'Cheltenham', 'Upper Darby', 'Millcreek', 'Whitehall', 'Penn Hills', 'Monroeville', 'Bethel Park', 'Northampton', 'Hazleton', 'Pottsville', 'Norristown', 'Johnstown', 'McKeesport', 'New Castle', 'State College', 'Chambersburg', 'Carlisle', 'Levittown', 'King of Prussia'],
  'pa': ['Philadelphia', 'Pittsburgh', 'Allentown', 'Erie', 'Reading', 'Scranton', 'Bethlehem', 'Lancaster', 'Harrisburg', 'Altoona', 'York', 'Wilkes-Barre', 'Chester', 'Norristown', 'State College'],

  'rhode island': ['Providence', 'Warwick', 'Cranston', 'Pawtucket', 'East Providence', 'Woonsocket', 'Coventry', 'Cumberland', 'North Providence', 'South Kingstown', 'West Warwick', 'Johnston', 'North Smithfield', 'Bristol', 'Smithfield', 'Lincoln', 'Westerly', 'Portsmouth', 'Barrington', 'Scituate'],
  'ri': ['Providence', 'Warwick', 'Cranston', 'Pawtucket', 'East Providence', 'Woonsocket', 'Coventry', 'Cumberland', 'North Providence', 'South Kingstown'],

  'south carolina': ['Charleston', 'Columbia', 'North Charleston', 'Mount Pleasant', 'Rock Hill', 'Greenville', 'Summerville', 'Goose Creek', 'Hilton Head Island', 'Sumter', 'Florence', 'Spartanburg', 'Aiken', 'Anderson', 'Conway', 'Myrtle Beach', 'Greer', 'Mauldin', 'Greenwood', 'Newberry', 'Lexington', 'Bluffton', 'Irmo', 'Simpsonville', 'Gaffney', 'Beaufort', 'Georgetown', 'Lancaster', 'Orangeburg', 'Easley', 'Cayce', 'Hartsville'],
  'sc': ['Charleston', 'Columbia', 'North Charleston', 'Mount Pleasant', 'Rock Hill', 'Greenville', 'Summerville', 'Goose Creek', 'Hilton Head Island', 'Sumter', 'Florence', 'Spartanburg', 'Aiken', 'Anderson'],

  'south dakota': ['Sioux Falls', 'Rapid City', 'Aberdeen', 'Brookings', 'Watertown', 'Mitchell', 'Yankton', 'Pierre', 'Huron', 'Vermillion', 'Spearfish', 'Box Elder', 'Mobridge', 'Lead', 'Madison', 'Hot Springs'],
  'sd': ['Sioux Falls', 'Rapid City', 'Aberdeen', 'Brookings', 'Watertown', 'Mitchell', 'Yankton', 'Pierre', 'Huron', 'Vermillion'],

  'tennessee': ['Nashville', 'Memphis', 'Knoxville', 'Chattanooga', 'Clarksville', 'Murfreesboro', 'Franklin', 'Jackson', 'Johnson City', 'Bartlett', 'Hendersonville', 'Kingsport', 'Collierville', 'Cleveland', 'Smyrna', 'Germantown', 'Brentwood', 'Columbia', 'Spring Hill', 'La Vergne', 'Cookeville', 'Maryville', 'Mount Juliet', 'Lebanon', 'Morristown', 'Gallatin', 'Oak Ridge', 'Millington', 'Dickson', 'Greeneville', 'Athens', 'Shelbyville', 'Elizabethton'],
  'tn': ['Nashville', 'Memphis', 'Knoxville', 'Chattanooga', 'Clarksville', 'Murfreesboro', 'Franklin', 'Jackson', 'Johnson City', 'Bartlett', 'Hendersonville', 'Kingsport', 'Collierville', 'Cleveland', 'Brentwood'],

  'texas': ['Houston', 'San Antonio', 'Dallas', 'Austin', 'Fort Worth', 'El Paso', 'Arlington', 'Corpus Christi', 'Plano', 'Laredo', 'Lubbock', 'Garland', 'Irving', 'Amarillo', 'Grand Prairie', 'McKinney', 'Frisco', 'Killeen', 'Mesquite', 'McAllen', 'Carrollton', 'Denton', 'Midland', 'Waco', 'Pearland', 'Odessa', 'Abilene', 'Round Rock', 'Beaumont', 'The Woodlands', 'Tyler', 'Richardson', 'Lewisville', 'San Angelo', 'Allen', 'Edinburg', 'League City', 'Sugar Land', 'Longview', 'Mission', 'Bryan', 'Wichita Falls', 'Baytown', 'Conroe', 'College Station', 'Pasadena', 'Rowlett', 'Katy', 'Pharr', 'New Braunfels', 'Flower Mound', 'Mansfield', 'Georgetown', 'Cedar Park', 'Pflugerville', 'Atascocita', 'Temple', 'Harlingen'],
  'tx': ['Houston', 'San Antonio', 'Dallas', 'Austin', 'Fort Worth', 'El Paso', 'Arlington', 'Corpus Christi', 'Plano', 'Laredo', 'Lubbock', 'Garland', 'Irving', 'Amarillo', 'McKinney', 'Frisco', 'Killeen', 'Mesquite', 'McAllen', 'Carrollton', 'Denton', 'Midland', 'Waco', 'Pearland'],

  'utah': ['Salt Lake City', 'West Valley City', 'Provo', 'West Jordan', 'Orem', 'Sandy', 'Ogden', 'St. George', 'Layton', 'South Jordan', 'Lehi', 'Millcreek', 'Taylorsville', 'Logan', 'Murray', 'Draper', 'Bountiful', 'Riverton', 'Roy', 'Spanish Fork', 'Pleasant Grove', 'Cottonwood Heights', 'Herriman', 'American Fork', 'Springville', 'Cedar City', 'Clearfield', 'West Haven', 'Kaysville', 'North Ogden', 'Syracuse', 'Magna', 'Clinton', 'Tooele', 'Midvale'],
  'ut': ['Salt Lake City', 'West Valley City', 'Provo', 'West Jordan', 'Orem', 'Sandy', 'Ogden', 'St. George', 'Layton', 'South Jordan', 'Lehi', 'Logan', 'Murray', 'Draper', 'Bountiful'],

  'vermont': ['Burlington', 'South Burlington', 'Rutland', 'Essex', 'Colchester', 'Bennington', 'Brattleboro', 'Williston', 'Shelburne', 'Milton', 'Hartford', 'Montpelier', 'Barre', 'Middlebury', 'Newport', 'St. Johnsbury', 'Vergennes', 'Morristown', 'Swanton'],
  'vt': ['Burlington', 'South Burlington', 'Rutland', 'Essex', 'Colchester', 'Bennington', 'Brattleboro', 'Montpelier', 'Barre'],

  'washington': ['Seattle', 'Spokane', 'Tacoma', 'Vancouver', 'Bellevue', 'Kent', 'Everett', 'Renton', 'Spokane Valley', 'Federal Way', 'Bellingham', 'Kirkland', 'Kennewick', 'Yakima', 'Redmond', 'Marysville', 'Pasco', 'South Hill', 'Shoreline', 'Richland', 'Lakewood', 'Sammamish', 'Burien', 'Olympia', 'Lacey', 'Edmonds', 'Puyallup', 'Bremerton', 'Lynnwood', 'Auburn', 'Bothell', 'Kenmore', 'Mount Vernon', 'Tukwila', 'Walla Walla', 'Pullman', 'Moses Lake', 'Wenatchee', 'Longview'],
  'wa': ['Seattle', 'Spokane', 'Tacoma', 'Vancouver', 'Bellevue', 'Kent', 'Everett', 'Renton', 'Federal Way', 'Bellingham', 'Kirkland', 'Kennewick', 'Yakima', 'Redmond', 'Marysville', 'Shoreline', 'Richland', 'Lakewood', 'Sammamish', 'Olympia'],

  'west virginia': ['Charleston', 'Huntington', 'Parkersburg', 'Morgantown', 'Wheeling', 'Weirton', 'Fairmont', 'Martinsburg', 'Beckley', 'Clarksburg', 'South Charleston', 'Teays Valley', 'St. Albans', 'Vienna', 'Bluefield', 'Dunbar', 'Bridgeport', 'Elkins', 'Cross Lanes', 'Oak Hill'],
  'wv': ['Charleston', 'Huntington', 'Parkersburg', 'Morgantown', 'Wheeling', 'Weirton', 'Fairmont', 'Martinsburg', 'Beckley', 'Clarksburg'],

  'wisconsin': ['Milwaukee', 'Madison', 'Green Bay', 'Kenosha', 'Racine', 'Appleton', 'Waukesha', 'Oshkosh', 'Eau Claire', 'Janesville', 'West Allis', 'La Crosse', 'Sheboygan', 'Wauwatosa', 'Fond du Lac', 'New Berlin', 'Wausau', 'Brookfield', 'Beloit', 'Greenfield', 'Menomonee Falls', 'Oak Creek', 'Franklin', 'Manitowoc', 'West Bend', 'Marshfield', 'Cudahy', 'Sun Prairie', 'Superior', 'South Milwaukee', 'Mequon', 'De Pere', 'Neenah', 'Mount Pleasant'],
  'wi': ['Milwaukee', 'Madison', 'Green Bay', 'Kenosha', 'Racine', 'Appleton', 'Waukesha', 'Oshkosh', 'Eau Claire', 'Janesville', 'West Allis', 'La Crosse', 'Sheboygan', 'Wauwatosa'],

  'wyoming': ['Cheyenne', 'Casper', 'Laramie', 'Gillette', 'Rock Springs', 'Sheridan', 'Green River', 'Evanston', 'Riverton', 'Jackson', 'Cody', 'Lander', 'Torrington', 'Douglas', 'Powell', 'Worland', 'Buffalo', 'Rawlins', 'Thermopolis', 'Wheatland'],
  'wy': ['Cheyenne', 'Casper', 'Laramie', 'Gillette', 'Rock Springs', 'Sheridan', 'Green River', 'Evanston', 'Riverton', 'Jackson'],

  // Canadian Provinces
  'british columbia': ['Vancouver', 'Surrey', 'Burnaby', 'Richmond', 'Kelowna', 'Abbotsford', 'Coquitlam', 'Langley', 'Saanich', 'Delta', 'Kamloops', 'Nanaimo', 'North Vancouver', 'Maple Ridge', 'New Westminster', 'Port Coquitlam', 'Prince George', 'Victoria', 'Chilliwack', 'Penticton', 'Vernon', 'Mission', 'Port Moody', 'Langford', 'West Kelowna'],
  'bc': ['Vancouver', 'Surrey', 'Burnaby', 'Richmond', 'Kelowna', 'Abbotsford', 'Coquitlam', 'Langley', 'Delta', 'Kamloops', 'Nanaimo', 'Victoria', 'Chilliwack', 'Prince George'],

  'quebec': ['Montreal', 'Quebec City', 'Laval', 'Longueuil', 'Sherbrooke', 'Gatineau', 'Saguenay', 'Lévis', 'Trois-Rivières', 'Terrebonne', 'Saint-Jean-sur-Richelieu', 'Chateauguay', 'Brossard', 'Repentigny', 'Drummondville', 'Saint-Jérôme', 'Blainville', 'Granby', 'Mirabel', 'Mascouche'],
  'qc': ['Montreal', 'Quebec City', 'Laval', 'Longueuil', 'Sherbrooke', 'Gatineau', 'Saguenay', 'Lévis', 'Trois-Rivières', 'Terrebonne'],

  'alberta': ['Calgary', 'Edmonton', 'Red Deer', 'Lethbridge', 'St. Albert', 'Medicine Hat', 'Grande Prairie', 'Airdrie', 'Spruce Grove', 'Leduc', 'Fort McMurray', 'Okotoks', 'Cochrane', 'Chestermere', 'Fort Saskatchewan', 'Lloydminster', 'Camrose', 'Cold Lake', 'Lacombe', 'Wetaskiwin'],
  'ab': ['Calgary', 'Edmonton', 'Red Deer', 'Lethbridge', 'St. Albert', 'Medicine Hat', 'Grande Prairie', 'Airdrie', 'Spruce Grove', 'Fort McMurray'],

  'saskatchewan': ['Saskatoon', 'Regina', 'Prince Albert', 'Moose Jaw', 'Swift Current', 'Yorkton', 'North Battleford', 'Estevan', 'Weyburn', 'Lloydminster', 'Martensville', 'Warman', 'Meadow Lake', 'Humboldt', 'Battleford'],
  'sk': ['Saskatoon', 'Regina', 'Prince Albert', 'Moose Jaw', 'Swift Current', 'Yorkton', 'North Battleford', 'Estevan', 'Weyburn'],

  'manitoba': ['Winnipeg', 'Brandon', 'Steinbach', 'Thompson', 'Portage la Prairie', 'Winkler', 'Selkirk', 'Morden', 'Dauphin', 'The Pas', 'Flin Flon', 'Swan River', 'Niverville', 'Stonewall', 'Neepawa'],
  'mb': ['Winnipeg', 'Brandon', 'Steinbach', 'Thompson', 'Portage la Prairie', 'Winkler', 'Selkirk', 'Morden', 'Dauphin'],
}

/**
 * A national city list, derived from STATE_MAP rather than written out.
 *
 * Four cities per state across all 50 states plus DC and the territories —
 * ~200 cities. Derived so it cannot drift from the per-state lists, and
 * ordered state by state so a truncated run still covers the country rather
 * than finishing California.
 *
 * Only the full-name state keys are used; the two-letter aliases hold the same
 * cities and would double every entry.
 */
const CITIES_PER_STATE_NATIONAL = 4

function buildNationalCities(): string[] {
  const out: string[] = []
  const seen = new Set<string>()
  for (const key of Object.keys(STATE_MAP)) {
    if (key.length <= 2) continue          // skip 'al', 'ak', … aliases
    for (const city of STATE_MAP[key].slice(0, CITIES_PER_STATE_NATIONAL)) {
      if (seen.has(city)) continue
      seen.add(city)
      out.push(city)
    }
  }
  return out
}

export const NATIONAL_CITIES = buildNationalCities()

export function expandLocationStatic(location: string): string[] | null {
  const key = location.toLowerCase().trim()

  // National first: "united states" would otherwise partial-match a state.
  if (['united states', 'usa', 'us', 'nationwide', 'national', 'america'].includes(key)) {
    return NATIONAL_CITIES
  }

  // Check metro map first (exact match)
  if (LOCATION_MAP[key]) return LOCATION_MAP[key]

  // Check state/province map (exact match — covers full name and abbreviation)
  if (STATE_MAP[key]) return STATE_MAP[key]

  // Partial match in the metro map. Both sides are length-guarded: without it
  // a two-character input matches any key containing those letters, so "ny"
  // would silently expand to whichever metro happened to contain "ny".
  for (const [k, v] of Object.entries(LOCATION_MAP)) {
    if (k.length > 3 && key.includes(k)) return v
    if (key.length > 3 && k.includes(key)) return v
  }

  // Partial match in the state map — but only where the location genuinely
  // *is* that state.
  //
  // This used to be a bare `key.includes(k)`, which is true of far more than
  // it looks. "Kansas City" contains "kansas", so a Kansas City run silently
  // expanded to Wichita, Topeka and Overland Park — a different metro in a
  // different state, since Kansas City is mostly in Missouri. "Indianapolis"
  // contains "indiana" and expanded to the whole state. Both returned plenty
  // of businesses, which is exactly why nobody noticed.
  //
  // So the state name has to be the tail of the location, not a substring of
  // it: "new york state" and "upstate new york" resolve, "kansas city" and
  // "indianapolis" do not.
  const stateKey = key.replace(/\s+(state|usa|us|america)$/,'').trim()
  for (const [k, v] of Object.entries(STATE_MAP)) {
    if (k.length <= 2) continue
    if (stateKey === k || stateKey.endsWith(` ${k}`)) return v
  }

  return null
}

/**
 * Generic sub-areas, for a location no table covers.
 *
 * `expandLocation` used to fall back to `[location]` — one city, one query —
 * and that single line is what a metro absent from `LOCATION_MAP` actually
 * got. "Med Spas / San Jose" and "Med Spas / Fresno" both asked for 500
 * businesses, ran exactly one query each, found 32, and finished. The tables
 * above were extended once and the fallback was left alone, so every metro
 * nobody had typed out yet still hit the original bug.
 *
 * A curated city list is better than this and should be added when a location
 * gets used in anger. But the floor must not be one query. Google Maps ranks
 * by proximity to the search string, so asking for the same niche in
 * "Downtown X", "North X" and "West X" returns materially different sets, and
 * the place_id dedupe makes the overlap free. Where a qualifier means nothing
 * for a given place, the results simply repeat and are deduped — the downside
 * is bounded, the upside is not.
 */
export function subAreaQueries(location: string): string[] {
  const trimmed = location.trim().replace(/[,:]+$/, '').trim()
  if (!trimmed) return [location]

  // Keep a trailing state code pinned to the end: "Downtown Fresno CA", not
  // "Downtown Fresno CA" losing its state or "Downtown CA Fresno".
  const m = trimmed.match(/^(.*?)[,\s]+([A-Za-z]{2})$/)
  const base = (m ? m[1] : trimmed).trim()
  const suffix = m ? ` ${m[2].toUpperCase()}` : ''

  return [
    `${base}${suffix}`,
    `Downtown ${base}${suffix}`,
    `North ${base}${suffix}`,
    `South ${base}${suffix}`,
    `East ${base}${suffix}`,
    `West ${base}${suffix}`,
    `Central ${base}${suffix}`,
  ]
}


/**
 * Expand a location into the city list to query.
 *
 * Falls back to the location itself, so an unknown phrase still produces one
 * sensible query instead of nothing.
 */
export function expandLocation(location: string): string[] {
  return expandLocationStatic(location) ?? subAreaQueries(location)
}

/** True when `location` has a curated city list rather than the generic fallback. */
export function hasCuratedCities(location: string): boolean {
  return expandLocationStatic(location) !== null
}

// ---------------------------------------------------------------------------
// Asking a model where the people are
//
// The curated maps cover US states and the metros someone has sat down and
// listed. Everything else — a Canadian province, a UK county, a state whose
// entry nobody wrote — used to fall through to `subAreaQueries`, which turns
// "Ontario" into "Downtown Ontario", "North Ontario" and five more phrases that
// are not places. Google answers those queries, which is worse than failing:
// the run looks like it worked and quietly searched nowhere.
//
// So a location with no curated list asks a model for the real cities instead.

import { askJson, type LlmResult } from './llm.js'

/** How many cities a state or province expands to. */
export const LLM_CITY_COUNT = 10

const CITY_SCHEMA = {
  type: 'object',
  properties: {
    /**
     * `is_region` is what makes this safe to run on any input. "Long Beach CA"
     * is a city and must expand to itself plus neighbours, not to the ten
     * biggest cities in something. The model is asked to classify before it
     * lists, so a mis-parse degrades to a sensible single query.
     */
    is_region: { type: 'boolean' },
    cities: {
      type: 'array',
      items: { type: 'string' },
      description: 'City names, largest population first. No state suffix.',
    },
  },
  required: ['is_region', 'cities'],
  additionalProperties: false,
} as const

interface CityAnswer { is_region: boolean; cities: string[] }

function cityPrompt(location: string, count: number): string {
  return `You are expanding a location for a local-business search.

Location: "${location}"

First decide whether this is a REGION (a state, province, county or country) or a single CITY or metro area.

- If it is a REGION: return the ${count} most populous cities in it, largest first.
- If it is a CITY or metro: return that city first, then up to 5 adjacent cities or suburbs.

Rules:
- Real, currently-inhabited city or town names only. No neighbourhoods, no directional inventions like "North Ontario".
- Bare city names. Do not append the state, province or country.
- No duplicates.`
}

/**
 * Cities for a location, using the curated list where one exists and a model
 * where one does not.
 *
 * The curated maps still win. They are free, instant, and were built against
 * this exact use; the model is the fallback for everything nobody has curated,
 * and it is asked for `LLM_CITY_COUNT` cities for a region.
 *
 * Never throws and never returns empty: a model outage degrades to the generic
 * sub-area behaviour rather than a campaign that discovers nothing.
 */
export async function expandLocationSmart(
  location: string,
  anthropicApiKey: string,
  count: number = LLM_CITY_COUNT,
): Promise<{ cities: string[]; source: 'curated' | 'llm' | 'fallback' }> {
  const curated = expandLocationStatic(location)
  if (curated?.length) return { cities: curated, source: 'curated' }

  if (!anthropicApiKey) return { cities: subAreaQueries(location), source: 'fallback' }

  let answer: LlmResult<CityAnswer>
  try {
    answer = await askJson<CityAnswer>(anthropicApiKey, cityPrompt(location, count), CITY_SCHEMA, 1024)
  } catch {
    return { cities: subAreaQueries(location), source: 'fallback' }
  }

  const cities = (answer.data?.cities ?? [])
    .map(c => (c ?? '').trim())
    .filter(Boolean)
    // A model asked for ten will occasionally give eleven. The cap is the
    // budget, so it is enforced here rather than trusted to the prompt.
    .slice(0, answer.data?.is_region ? count : 6)

  const unique = [...new Set(cities.map(c => c.toLowerCase()))]
    .map(lower => cities.find(c => c.toLowerCase() === lower)!)

  if (!unique.length) return { cities: subAreaQueries(location), source: 'fallback' }
  return { cities: unique, source: 'llm' }
}
