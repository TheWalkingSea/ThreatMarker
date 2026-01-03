var a = 0;
var b = 0;

while (tainted) {
    a;
    a++;
    break;
    
    b++;
}

a;
b;


var c = 0;
var d = 0;

while (tainted) {
    c;
    c++;
    continue;
    
    d++;
}

c;
d;