var a = 0;
var b = 0;

for (var i = 0; i < tainted; i++) {
  a;
  a++;
  break;
}

a;
0;


var c = 0;
var d = 0;

for (var j = 0; j < tainted; j++) {
  c;
  c++;
  continue;
}

c;
0;
