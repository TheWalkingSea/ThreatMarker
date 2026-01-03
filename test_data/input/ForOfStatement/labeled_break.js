var a = [1, 2, 3];
var b = [4, 5, 6];
var sum = 0;

outer: 
for (var i of a) {
    i;
    for (var j of b) {
        j;
        if (i + j == 7) {
            break outer;
        }
        sum = sum + i + j;
    }
}

sum;
