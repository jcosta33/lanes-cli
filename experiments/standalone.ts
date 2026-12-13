if (process.argv.includes('--json')) {
  console.log(JSON.stringify({ marker: 'standalone-ok' }));
} else {
  console.log('standalone-ok');
}
