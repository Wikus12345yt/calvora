<?php
// Only for the disposable, network-internal Baïkal test service. Never replace a live database.
use Symfony\Component\Yaml\Yaml;

chdir('/var/www/baikal');
require 'vendor/autoload.php';
$file = '/var/www/baikal/Specific/db/db.sqlite';
if (file_exists($file) || file_exists('config/baikal.yaml')) {
    throw new RuntimeException('Baikal test fixture requires empty data directories');
}
if (!is_dir('Specific/db')) {
    mkdir('Specific/db', 0755, true);
}
$system = [
    'configured_version' => '0.10.1', 'timezone' => 'UTC', 'cal_enabled' => true,
    'card_enabled' => false, 'dav_auth_type' => 'Digest', 'auth_realm' => 'BaikalDAV',
    'admin_passwordhash' => bin2hex(random_bytes(32)), 'base_uri' => '',
    'invite_from' => '', 'failed_access_message' => '',
];
$config = ['system' => $system, 'database' => ['backend' => 'sqlite', 'sqlite_file' => $file]];
$db = new PDO('sqlite:' . $file, null, null, [PDO::ATTR_ERRMODE => PDO::ERRMODE_EXCEPTION]);
$db->exec(file_get_contents('Core/Resources/Db/SQLite/db.sql'));
$db->prepare('INSERT INTO users (username, digesta1) VALUES (?, ?)')
   ->execute(['testuser', md5('testuser:BaikalDAV:testpass')]);
$db->exec("INSERT INTO principals (uri, displayname) VALUES ('principals/testuser', 'Calvora Test')");
$db->exec("INSERT INTO calendars (id, components) VALUES (1, 'VEVENT,VTODO')");
$db->exec("INSERT INTO calendarinstances (calendarid, principaluri, access, displayname, uri)
           VALUES (1, 'principals/testuser', 1, 'Calvora Digest', 'default')");
if (!file_put_contents('config/baikal.yaml', Yaml::dump($config))) {
    throw new RuntimeException('Failed to write Baikal test configuration');
}
