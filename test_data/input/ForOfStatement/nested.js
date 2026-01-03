var outer = [1, 2];
var inner = [3, 4];
var sum = 0;

for (var i of outer) {
    i;
    for (var j of inner) {
        j;
        sum = sum + i + j;
    }
}

sum;
